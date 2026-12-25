import { readFileSync, type Dirent } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'

/** Folders for what a build writes. Below a source root the same names are ordinary packages: `adapter/out`. */
const BUILD_DIRS = new Set(['target', 'build', 'out', 'dist', 'bin'])
const SOURCE_ROOT = /(?:^|\/)src\/[^/]+\/(?:java|resources)\//
/** Test source sets: test, integrationTest, testFixtures... */
const TEST_SOURCES = /(?:^|\/)src\/[^/]*test[^/]*\//i

export interface SourceFile {
  /** Relative to the analysed folder, with forward slashes. */
  file: string
  mtimeMs: number
  size: number
}

/** Whether a folder is left out, given that the folders around it are not. */
function isSkipped(folder: string): boolean {
  const name = folder.slice(folder.lastIndexOf('/') + 1)
  return name.startsWith('.') || name === 'node_modules' || (BUILD_DIRS.has(name) && !SOURCE_ROOT.test(folder)) || TEST_SOURCES.test(`${folder}/`)
}

export function isAnalysedPath(file: string): boolean {
  if (!/\.(java|xml)$/.test(file)) return false
  for (let at = file.indexOf('/'); at >= 0; at = file.indexOf('/', at + 1)) if (isSkipped(file.slice(0, at))) return false
  return true
}

/** Lists Java and XML files. Symbolic links are not followed; folders that cannot be read are skipped. */
export async function listSources(root: string, onFolder?: (folder: string, folders: number, files: number) => void): Promise<SourceFile[]> {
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
        if (e.isDirectory()) return isSkipped(path) ? undefined : walk(path)
        return e.isFile() && isAnalysedPath(path) ? add(path) : undefined
      }),
    )
  }
  await walk('')
  return out.sort((a, b) => (a.file < b.file ? -1 : 1))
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
