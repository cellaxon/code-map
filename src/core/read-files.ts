// Reads and parses files, in several threads when there are many: that is most of the work of a first analysis.
import { availableParallelism } from 'node:os'
import { Worker } from 'node:worker_threads'
import type { Language, Reader } from './language'
import { pacer } from './pace'
import { loadSource, readAhead, rulesFor, type SourceFile, type SourceText } from './source-files'
import type { FileProblem } from './types'

/** What one file contributes to the map. Later steps must not change it. */
export interface ExtractedFile {
  mtimeMs: number
  size: number
  problems: FileProblem[]
  /** In the form of the language that reads it. Absent if the file has nothing to do with the map. */
  data?: unknown
}

export interface Threads {
  /** The bundle of reader-thread.ts. */
  script: string
  /** As many as the files are worth, unless said otherwise. */
  count?: number
}
export interface ReaderData {
  root: string
  wasmDir: string
}
/** From a thread: the file that it begins with, or what it has read. */
export type ReaderMessage = { at: string } | { read: [string, ExtractedFile][] }

/** Starting a thread takes about as long as reading this much. */
const WORTH_A_THREAD = 1_000_000
const MAX_THREADS = 6
/** Sent at once, at most. Small enough for the threads to end at about the same time. */
const BATCH = 200_000

export const languageOf = (file: string, languages: readonly Language[]): Language | undefined => {
  const rules = rulesFor(file, languages.map((l) => l.files))
  return languages.find((l) => l.files === rules)
}

/** Reads files one after the other, in the thread that asks. */
export async function* readHere(files: SourceFile[], { root, wasmDir }: ReaderData, languages: readonly Language[], onStart: (file: string) => void): AsyncGenerator<[string, ExtractedFile]> {
  const readers = new Map<Language, Reader<unknown>>()
  const load = async (s: SourceFile): Promise<{ s: SourceFile; source: SourceText | Error }> => ({
    s,
    source: await loadSource(root, s.file).catch((e: unknown) => (e instanceof Error ? e : new Error(String(e)))),
  })
  try {
    for await (const { s, source } of readAhead(files, load)) {
      const language = languageOf(s.file, languages)
      if (!language) throw new Error(`no language for ${s.file}`)
      let reader = readers.get(language)
      if (!reader) readers.set(language, (reader = await language.open(wasmDir)))
      // Before parsing, so that a file that takes long is the one named.
      onStart(s.file)
      yield [s.file, extract(reader, s, source)]
    }
  } finally {
    for (const r of readers.values()) r.close()
  }
}

function extract(reader: Reader<unknown>, { file, mtimeMs, size }: SourceFile, source: SourceText | Error): ExtractedFile {
  const problems: FileProblem[] = []
  const done = (data?: unknown): ExtractedFile => ({ mtimeMs, size, problems, ...(data === undefined ? {} : { data }) })
  try {
    if (source instanceof Error) throw source
    const { text, utf8 } = source
    const found = reader.read(file, text)
    if (!found) return done()
    if (found.syntaxErrorLine !== undefined) problems.push({ file, reason: 'syntax', line: found.syntaxErrorLine })
    if (!utf8) problems.push({ file, reason: 'encoding' })
    return done(found.data)
  } catch (e) {
    // The message of a file system error holds the full path; its code says enough.
    const detail = e instanceof Error ? ((e as NodeJS.ErrnoException).code ?? e.message.split('\n')[0] ?? '') : String(e)
    problems.push({ file, reason: 'read', detail })
    return done()
  }
}

/** Hands every file to `onRead` once, in any order. The result does not depend on the threads, nor on whether they work at all. */
export async function readFiles(files: SourceFile[], at: ReaderData, languages: readonly Language[], threads: Threads | undefined, onStart: (file: string) => void, onRead: (file: string, is: ExtractedFile) => void): Promise<void> {
  const bytes = files.reduce((sum, f) => sum + f.size, 0)
  // Half of the processors are left to the editor and to others.
  const count = threads?.count ?? Math.min(MAX_THREADS, Math.floor(availableParallelism() / 2), Math.floor(bytes / WORTH_A_THREAD))
  const left = threads && count > 1 ? await readInThreads(files, at, { script: threads.script, count }, onStart, onRead) : files
  const pause = pacer()
  for await (const [file, is] of readHere(left, at, languages, onStart)) {
    onRead(file, is)
    await pause()
  }
}

/** Returns the files that no thread has read, because the threads did not start or died. */
async function readInThreads(files: SourceFile[], at: ReaderData, { script, count }: { script: string; count: number }, onStart: (file: string) => void, onRead: (file: string, is: ExtractedFile) => void): Promise<SourceFile[]> {
  const batches = batchesOf(files, Math.min(BATCH, files.reduce((sum, f) => sum + f.size, 0) / count / 4))
  const left = new Map(files.map((f) => [f.file, f]))
  let next = 0
  const run = (): Promise<void> =>
    new Promise((done) => {
      let worker: Worker
      try {
        worker = new Worker(script, { workerData: at })
      } catch {
        return done()
      }
      const give = (): void => {
        const batch = batches[next++]
        if (batch) worker.postMessage(batch)
        else void worker.terminate()
      }
      worker.on('message', (m: ReaderMessage) => {
        if ('at' in m) return onStart(m.at)
        for (const [file, is] of m.read) {
          left.delete(file)
          onRead(file, is)
        }
        give()
      })
      // What it had is read by the calling thread afterwards: another thread might die of the same file.
      worker.on('error', () => undefined)
      worker.on('exit', () => done())
      give()
    })
  await Promise.all(Array.from({ length: Math.min(count, batches.length) }, run))
  return [...left.values()]
}

function batchesOf(files: SourceFile[], limit: number): SourceFile[][] {
  const out: SourceFile[][] = []
  let size = limit
  for (const f of files) {
    if (size >= limit) {
      out.push([])
      size = 0
    }
    out.at(-1)?.push(f)
    size += f.size
  }
  return out
}
