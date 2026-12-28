import { readFileSync, type Dirent } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'

/** Which files a language is written in. */
export interface FileRules {
  /** Every file that is read. */
  sources: RegExp
  /** Those with functions in them, in which the editor offers the map. */
  code: RegExp
  /** Of the sources, those that only matter in a folder with a project file or below one. */
  beside?: RegExp
  /** ID of the language in VS Code. */
  editorLanguage: string
  /** They show that a folder holds such a project. */
  projectFiles: string[]
  /** Whether a folder holds only tests or what a build writes, given that the folders around it do not. */
  isSkipped(folder: string): boolean
}

export interface SourceFile {
  /** Relative to the analysed folder, with forward slashes. */
  file: string
  mtimeMs: number
  size: number
}

const isHidden = (folder: string): boolean => {
  const name = folder.slice(folder.lastIndexOf('/') + 1)
  return name.startsWith('.') || name === 'node_modules'
}
const isLeftOut = (folder: string, rules: FileRules): boolean => isHidden(folder) || rules.isSkipped(folder)

/** Whether a language looks into the folders around a file. */
function isLookedInto(file: string, rules: FileRules): boolean {
  for (let at = file.indexOf('/'); at >= 0; at = file.indexOf('/', at + 1)) if (isLeftOut(file.slice(0, at), rules)) return false
  return true
}

/** The rules under which a file is read; none for other files. */
export const rulesFor = (file: string, all: readonly FileRules[]): FileRules | undefined => all.find((r) => r.sources.test(file) && isLookedInto(file, r))
export const mayHoldSources = (folder: string, all: readonly FileRules[]): boolean => all.some((r) => isLookedInto(`${folder}/`, r))

/** Lists the files to read. Symbolic links are not followed; folders that cannot be read are skipped. */
export async function listSources(root: string, all: readonly FileRules[], onFolder?: (folder: string, folders: number, files: number) => void): Promise<SourceFile[]> {
  const out: SourceFile[] = []
  const add = async (file: string): Promise<void> => {
    try {
      const s = await stat(join(root, file))
      out.push({ file, mtimeMs: s.mtimeMs, size: s.size })
    } catch {
      // deleted since it was listed
    }
  }
  let folders = 0
  const walk = async (dir: string): Promise<void> => {
    const entries = await readdir(join(root, dir), { withFileTypes: true }).catch((): Dirent[] => [])
    onFolder?.(dir, ++folders, out.length)
    await Promise.all(
      entries.map((e) => {
        const path = dir ? `${dir}/${e.name}` : e.name
        if (e.isDirectory()) return all.every((r) => isLeftOut(path, r)) ? undefined : walk(path)
        return e.isFile() && rulesFor(path, all) ? add(path) : undefined
      }),
    )
  }
  await walk('')
  return withoutStrays(out, all).sort((a, b) => (a.file < b.file ? -1 : 1))
}

function withoutStrays(files: SourceFile[], all: readonly FileRules[]): SourceFile[] {
  const projects = new Map(all.map((r) => [r, r.beside ? files.flatMap(({ file }) => (r.projectFiles.includes(file.slice(file.lastIndexOf('/') + 1)) ? [file.slice(0, file.lastIndexOf('/') + 1)] : [])) : []]))
  return files.filter(({ file }) => {
    const rules = all.some((r) => r.beside?.test(file)) ? rulesFor(file, all) : undefined
    return !rules?.beside?.test(file) || projects.get(rules)?.some((dir) => file.startsWith(dir))
  })
}

/** `load` must not reject. Yields the results in order while the next few are already being loaded: disk access dominates. */
export async function* readAhead<T, R>(items: T[], load: (item: T) => Promise<R>, window = 32): AsyncGenerator<R> {
  const pending: Promise<R>[] = []
  let next = 0
  while (next < items.length || pending.length) {
    while (next < items.length && pending.length < window) {
      pending.push(load(items[next++] as T))
    }
    yield await (pending.shift() as Promise<R>)
  }
}

const strict = new TextDecoder('utf-8', { fatal: true })
const lenient = new TextDecoder('utf-8')

export interface SourceText {
  text: string
  utf8: boolean
}

/** Decodes as UTF-8. Other encodings still give usable code, only their non-ASCII text is garbled. */
export function decode(bytes: Uint8Array): SourceText {
  try {
    return { text: strict.decode(bytes), utf8: true }
  } catch {
    return { text: lenient.decode(bytes), utf8: false }
  }
}
export const loadSource = async (root: string, file: string): Promise<SourceText> => decode(await readFile(join(root, file)))
export const readSource = (root: string, file: string): SourceText => decode(readFileSync(join(root, file)))

export const splitLines = (text: string): string[] => text.split(/\r\n|\r|\n/)
