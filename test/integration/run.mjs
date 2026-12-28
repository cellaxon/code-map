// npm run test:integration [-- trusted|untrusted] : drives the built extension inside a real VS Code.
// CODEMAP_TEST_ONLY: runs the tests whose name contains this. CODEMAP_TEST_PROJECT: another project to open, in place;
// combine it with a test that does not depend on the fixture, such as "responsive".
// CODEMAP_VSCODE: executable to use; otherwise the version in CODEMAP_VSCODE_VERSION (default: stable) is downloaded.
import * as esbuild from 'esbuild'
import { downloadAndUnzipVSCode } from '@vscode/test-electron'
import { execFileSync, spawn } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { nodeBundle } from '../../scripts/bundle-options.mjs'

// Generous: starting and closing a window takes minutes on a slow disk.
const TIMEOUT_MS = 300_000
const root = resolve(import.meta.dirname, '../..')
const wanted = process.argv.slice(2)
const modes = wanted.length ? wanted : ['trusted', 'untrusted']
const code = process.env.CODEMAP_VSCODE ?? onMac(await downloadAndUnzipVSCode({ version: process.env.CODEMAP_VSCODE_VERSION ?? 'stable', cachePath: join(root, '.vscode-test') }))
await esbuild.build({ ...nodeBundle, entryPoints: [join(root, 'test/integration/suite.ts')], outfile: join(root, 'tmp/integration/suite.cjs') })

/** VS Code for macOS has renamed its executable. The downloader knows the new name from 4.0 on, which needs a newer Node. */
function onMac(executable) {
  if (process.platform !== 'darwin' || existsSync(executable)) return executable
  const name = /<key>CFBundleExecutable<\/key>\s*<string>([^<]+)</.exec(readFileSync(resolve(executable, '../../Info.plist'), 'utf8'))?.[1]
  if (!name) throw new Error(`no executable in ${resolve(executable, '../../..')}`)
  return resolve(executable, '..', name)
}

async function run(mode) {
  const dir = mkdtempSync(join(tmpdir(), 'codemap-it-'))
  const project = process.env.CODEMAP_TEST_PROJECT ? resolve(process.env.CODEMAP_TEST_PROJECT) : join(dir, 'shop')
  const report = join(dir, 'report.txt')
  if (!process.env.CODEMAP_TEST_PROJECT) {
    cpSync(join(root, 'test/fixtures/basic'), project, { recursive: true })
    writeFileSync(join(project, 'pom.xml'), '<project/>\n')
    const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: project, stdio: 'ignore' })
    git('init', '-q')
    git('add', '-A')
    git('commit', '-q', '-m', 'start')
  }
  mkdirSync(join(dir, 'user/User'), { recursive: true })
  writeFileSync(join(dir, 'user/User/settings.json'), JSON.stringify({ 'security.workspace.trust.startupPrompt': 'never', 'telemetry.telemetryLevel': 'off' }))
  const env = { ...process.env, CODEMAP_TEST_MODE: mode, CODEMAP_TEST_REPORT: report }
  for (const key of Object.keys(env)) if (key === 'ELECTRON_RUN_AS_NODE' || key.startsWith('VSCODE_')) delete env[key]
  const args = [
    project,
    `--user-data-dir=${join(dir, 'user')}`,
    `--extensions-dir=${join(dir, 'extensions')}`,
    `--extensionDevelopmentPath=${process.env.CODEMAP_EXTENSION ?? root}`,
    `--extensionTestsPath=${join(root, 'tmp/integration/suite.cjs')}`,
    '--disable-updates',
    '--skip-welcome',
    '--skip-release-notes',
    ...(mode === 'trusted' ? ['--disable-workspace-trust'] : []),
    // The machines that run this on Linux do not let a program without an installation have a sandbox.
    ...(process.platform === 'linux' ? ['--no-sandbox'] : []),
  ]
  const status = await new Promise((done, fail) => {
    const child = spawn(code, args, { env, stdio: 'ignore' })
    const timer = setTimeout(() => (child.kill(), done('timeout')), TIMEOUT_MS)
    child.on('error', fail)
    child.on('exit', (exit) => (clearTimeout(timer), done(exit)))
  })
  console.log(`== ${mode}: ${status === 0 ? 'passed' : `FAILED (${status})`}\n${existsSync(report) ? readFileSync(report, 'utf8') : 'no report'}`)
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
  return status === 0
}

let ok = true
for (const mode of modes) ok = (await run(mode)) && ok
process.exit(ok ? 0 : 1)
