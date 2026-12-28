// What has changed in a project since a commit, as Git sees it. Git may run programs that the settings of a
// repository name, so this is only for projects that the user trusts.
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { CodeMapError } from './errors'
import { findProgram } from './find-program'
import { decode } from './source-files'

const TIMEOUT_MS = 60_000
const MAX_BRANCHES = 100
/** Branches that others usually start from. */
const USUAL = ['origin/main', 'origin/master', 'origin/develop', 'main', 'master', 'develop']

export interface Changes {
  /** Branches to compare with, the likely ones first. */
  bases: string[]
  /** Files that differ, relative to the analysed folder. */
  files: string[]
  /** The former text of a file; absent when there was none. */
  before: (files: string[]) => Promise<Map<string, string>>
}

/** Installers offer to leave Git out of PATH on Windows. */
function gitProgram(): string {
  const usual = [process.env.ProgramFiles, process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Programs')].flatMap((f) => (f ? join(f, 'Git', 'cmd', 'git.exe') : []))
  const program = findProgram('git', ['.exe']) ?? (process.platform === 'win32' ? usual.find((f) => existsSync(f)) : undefined)
  if (!program) throw new CodeMapError('gitMissing')
  return program
}

function run(root: string, args: string[], input = ''): Promise<Buffer> {
  const program = gitProgram()
  return new Promise((done, fail) => {
    // Nothing is written to the repository, and nothing is fetched into one that was cloned in part.
    const env = { ...process.env, LC_ALL: 'C', GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' }
    const child = spawn(program, ['-c', 'core.fsmonitor=false', ...args], { cwd: root, env, windowsHide: true, timeout: TIMEOUT_MS })
    const out: Buffer[] = []
    let errors = ''
    child.stdout.on('data', (d: Buffer) => out.push(d))
    child.stderr.setEncoding('utf8').on('data', (d: string) => (errors += d))
    child.on('error', (e) => fail(new CodeMapError('gitFailed', { message: e.message })))
    child.on('close', (code) => {
      if (code === 0) done(Buffer.concat(out))
      else if (/not a git repository/i.test(errors)) fail(new CodeMapError('gitNoRepository'))
      else fail(new CodeMapError('gitFailed', { message: errors.trim().split('\n')[0] || `git ${args[0]}: ${code ?? 'timeout'}` }))
    })
    child.stdin.on('error', () => undefined) // it ended before it had read everything
    child.stdin.end(input)
  })
}
const text = async (root: string, args: string[], input?: string): Promise<string> => (await run(root, args, input)).toString('utf8').trim()
const names = async (root: string, args: string[]): Promise<string[]> => (await run(root, args)).toString('utf8').split('\0').filter(Boolean)

/** Both, or the error of one, but only when both have ended: Windows does not let go of a folder that Git still runs in. */
async function both<A, B>(a: Promise<A>, b: Promise<B>): Promise<[A, B]> {
  await Promise.allSettled([a, b])
  return Promise.all([a, b])
}

async function branches(root: string): Promise<string[]> {
  const lines = (await text(root, ['for-each-ref', '--sort=-committerdate', '--format=%(refname) %(HEAD) %(symref)', 'refs/heads', 'refs/remotes'])).split('\n').filter(Boolean)
  const short = (ref: string): string => ref.replace(/^refs\/(?:heads|remotes)\//, '')
  const all: string[] = []
  const first: string[] = []
  for (const line of lines) {
    const [ref = '', head, link] = line.split(' ')
    if (link) first.push(short(link)) // origin/HEAD: the default branch
    else if (head !== '*') all.push(short(ref))
  }
  return [...new Set([...first, ...USUAL, ...all])].filter((b) => all.includes(b)).slice(0, MAX_BRANCHES)
}

/** The commit that a branch and the current state have in common; the last commit when `base` is empty. */
async function commitOf(root: string, base: string): Promise<string> {
  const commit = (name: string): Promise<string> => text(root, ['rev-parse', '--verify', '--quiet', `${name}^{commit}`])
  if (!base) return commit('HEAD').catch(() => text(root, ['hash-object', '-t', 'tree', '--stdin'])) // nothing has been committed yet
  if (base.startsWith('-')) throw new CodeMapError('gitNoRef', { name: base })
  const other = await commit(base).catch(() => Promise.reject(new CodeMapError('gitNoRef', { name: base })))
  return text(root, ['merge-base', 'HEAD', other]).catch(() => Promise.reject(new CodeMapError('gitNoBase', { name: base })))
}

/** Former versions of files. A file that did not exist is left out. */
async function contents(root: string, commit: string, prefix: string, files: string[]): Promise<Map<string, string>> {
  const asked = files.filter((f) => !f.includes('\n'))
  const out = new Map<string, string>()
  if (!asked.length) return out
  const bytes = await run(root, ['cat-file', '--batch'], asked.map((f) => `${commit}:${prefix}${f}\n`).join(''))
  let at = 0
  for (const file of asked) {
    const end = bytes.indexOf(10, at)
    if (end < 0) break
    const size = /^[0-9a-f]+ (\w+) (\d+)$/.exec(bytes.toString('utf8', at, end))
    at = end + 1
    if (!size) continue // "... missing"
    const length = Number(size[2])
    if (size[1] === 'blob') out.set(file, decode(bytes.subarray(at, at + length)).text)
    at += length + 1
  }
  return out
}

/** What differs from the last commit, or, with a branch, from where the two parted; files not yet added included. */
export async function changesSince(root: string, base: string): Promise<Changes> {
  const prefix = await text(root, ['rev-parse', '--show-prefix'])
  const [commit, bases] = await both(commitOf(root, base), branches(root))
  const [changed, added] = await both(
    names(root, ['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--ignore-submodules', '--relative', '--name-only', '-z', commit, '--']),
    names(root, ['ls-files', '--others', '--exclude-standard', '-z']),
  )
  return { bases, files: [...new Set([...changed, ...added])].sort(), before: (files) => contents(root, commit, prefix, files) }
}
