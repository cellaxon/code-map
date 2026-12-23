import { readFileSync, type Dirent } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'

const SKIP_DIRS = new Set(['node_modules', 'target', 'build', 'out', 'dist', 'bin'])
/** Test source sets: test, integrationTest, testFixtures... */
const TEST_SOURCES = /(?:^|\/)src\/[^/]*test[^/]*\//i

export interface SourceFile {
  /** Relative to the analysed folder, with forward slashes. */
  file: string
  mtimeMs: number
  size: number
}

export const isAnalysedPath = (file: string): boolean =>
  /\.(java|xml)$/.test(file) && !TEST_SOURCES.test(file) && !file.split('/').slice(0, -1).some((d) => d.startsWith('.') || SKIP_DIRS.has(d))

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
        if (e.isDirectory()) return e.name.startsWith('.') || SKIP_DIRS.has(e.name) || TEST_SOURCES.test(`${path}/`) ? undefined : walk(path)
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
function decode(bytes: Uint8Array): SourceText {
  try {
    return { text: strict.decode(bytes), utf8: true }
  } catch {
    return { text: lenient.decode(bytes), utf8: false }
  }
}
export const loadSource = async (root: string, file: string): Promise<SourceText> => decode(await readFile(join(root, file)))
export const readSource = (root: string, file: string): SourceText => decode(readFileSync(join(root, file)))

export const splitLines = (text: string): string[] => text.split(/\r\n|\r|\n/)
