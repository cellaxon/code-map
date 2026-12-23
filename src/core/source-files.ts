import { readdirSync, readFileSync, statSync, type Dirent } from 'node:fs'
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
export function listSources(root: string): SourceFile[] {
  const out: SourceFile[] = []
  const walk = (dir: string): void => {
    let entries: Dirent[]
    try {
      entries = readdirSync(join(root, dir), { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      const path = dir ? `${dir}/${e.name}` : e.name
      if (e.isDirectory()) {
        if (!e.name.startsWith('.') && !SKIP_DIRS.has(e.name) && !TEST_SOURCES.test(`${path}/`)) walk(path)
      } else if (e.isFile() && isAnalysedPath(path)) {
        try {
          const s = statSync(join(root, path))
          out.push({ file: path, mtimeMs: s.mtimeMs, size: s.size })
        } catch {
          // deleted since it was listed
        }
      }
    }
  }
  walk('')
  return out.sort((a, b) => (a.file < b.file ? -1 : 1))
}

const strict = new TextDecoder('utf-8', { fatal: true })
const lenient = new TextDecoder('utf-8')

/** Decodes as UTF-8. Other encodings still give usable code, only their non-ASCII text is garbled. */
export function readSource(root: string, file: string): { text: string; utf8: boolean } {
  const bytes = readFileSync(join(root, file))
  try {
    return { text: strict.decode(bytes), utf8: true }
  } catch {
    return { text: lenient.decode(bytes), utf8: false }
  }
}

export const splitLines = (text: string): string[] => text.split(/\r\n|\r|\n/)
