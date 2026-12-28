import { basename } from 'node:path'
import { Codebase } from './code'
import { Graph, type AppliedRecord } from './graph'
import type { Language, Reader } from './language'
import { LANGUAGES } from './languages'
import { pacer } from './pace'
import { evidenceOf, findSnippet, loadRecords, rangeHash, snippetAt, WHO_CALLS, type CodeRecord, type StoreProblem } from './records'
import { listSources, loadSource, readAhead, readSource, rulesFor, splitLines, type FileRules, type SourceFile, type SourceText } from './source-files'
import { impactOf } from './impact'
import type { EndpointRef, FileProblem, Flow, FoundCode, Impact, MethodHit, MethodLine, Progress, ProjectStats, ProjectSummary, TableInfo, TypeRef } from './types'

export interface AnalyzeOptions {
  /** Folder that holds web-tree-sitter.wasm and the grammars. */
  wasmDir: string
  /** All that there are, unless said otherwise. */
  languages?: readonly Language[]
  maxDepth?: number
  /** Keep and pass the same map to read only changed files the next time. */
  cache?: FileCache
  /** Called at every change of phase, and at most every 100 ms within one. */
  onProgress?: (p: Progress) => void
}
/** What one file contributes to the map. Later steps must not change it. */
export interface ExtractedFile {
  mtimeMs: number
  size: number
  problems: FileProblem[]
  /** In the form of the language that reads it. Absent if the file has nothing to do with the map. */
  data?: unknown
}
export type FileCache = Map<string, ExtractedFile>

export interface Timings {
  filesRead: number
  /** Reading and parsing files. */
  extractMs: number
  graphMs: number
}

const REPORT_EVERY_MS = 100

/** Passes on the first report of each phase and then only one now and then: there may be thousands. */
function throttle(report: AnalyzeOptions['onProgress']): (p: Progress) => void {
  let phase = ''
  let last = 0
  return (p) => {
    const now = performance.now()
    if (!report || (p.phase === phase && now - last < REPORT_EVERY_MS)) return
    phase = p.phase
    last = now
    report(p)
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

const rulesOf = (languages: readonly Language[]): FileRules[] => languages.map((l) => l.files)
function languageOf(file: string, languages: readonly Language[]): Language | undefined {
  const rules = rulesFor(file, rulesOf(languages))
  return languages.find((l) => l.files === rules)
}

/** Brings the cache in line with the files on disk: reads new and changed files, forgets deleted ones. */
async function updateCache(cache: FileCache, sources: SourceFile[], root: string, wasmDir: string, languages: readonly Language[], report: (p: Progress) => void): Promise<number> {
  const listed = new Set(sources.map((s) => s.file))
  for (const file of cache.keys()) if (!listed.has(file)) cache.delete(file)
  const changed = sources.filter((s) => {
    const known = cache.get(s.file)
    // A file that could not be read may be readable now, without having changed.
    return !known || known.mtimeMs !== s.mtimeMs || known.size !== s.size || known.problems.some((p) => p.reason === 'read')
  })
  if (!changed.length) return 0
  const readers = new Map<Language, Reader<unknown>>()
  const readerOf = async (file: string): Promise<Reader<unknown>> => {
    const language = languageOf(file, languages)
    if (!language) throw new Error(`no language for ${file}`)
    let reader = readers.get(language)
    if (!reader) readers.set(language, (reader = await language.open(wasmDir)))
    return reader
  }
  try {
    const pause = pacer()
    const load = async (s: SourceFile): Promise<{ s: SourceFile; source: SourceText | Error }> => ({
      s,
      source: await loadSource(root, s.file).catch((e: unknown) => (e instanceof Error ? e : new Error(String(e)))),
    })
    let done = 0
    report({ phase: 'read', done, total: changed.length, at: changed[0]?.file ?? '' })
    for await (const { s, source } of readAhead(changed, load)) {
      // Before parsing, so that a file that takes long is the one named.
      report({ phase: 'read', done: done++, total: changed.length, at: s.file })
      cache.set(s.file, extract(await readerOf(s.file), s, source))
      await pause()
    }
  } finally {
    for (const r of readers.values()) r.close()
  }
  return changed.length
}

/** Analyses a project folder. Yields between files so that the calling thread can answer messages. */
export async function analyze(root: string, options: AnalyzeOptions): Promise<Analysis> {
  const started = performance.now()
  const report = throttle(options.onProgress)
  const languages = options.languages ?? LANGUAGES
  const sources = await listSources(root, rulesOf(languages), (at, folders, files) => report({ phase: 'scan', folders, files, at }))
  const cache = options.cache ?? new Map<string, ExtractedFile>()
  const filesRead = await updateCache(cache, sources, root, options.wasmDir, languages, report)
  const read = new Map<Language, unknown[]>()
  const problems: FileProblem[] = []
  const files = new Set<string>()
  for (const { file } of sources) {
    const known = cache.get(file)
    if (!known) continue
    problems.push(...known.problems)
    const language = known.data === undefined ? undefined : languageOf(file, languages)
    if (!language) continue
    files.add(file)
    const list = read.get(language)
    if (list) list.push(known.data)
    else read.set(language, [known.data])
  }
  const extracted = performance.now()
  report({ phase: 'build', files: files.size })
  const code = new Codebase(languages.map((l) => l.link(read.get(l) ?? [])))
  const { entries, problem } = loadRecords(root)
  const records = applyRecords(root, code, entries)
  // Someone may have recorded a job or listener already: that record, with its name and evidence, is shown instead.
  const recorded = new Set(records.map((r) => (r.type === 'entry' && r.status !== 'broken' ? `${r.entryType}:${r.method}` : '')))
  const entryPoints = code.entryPoints.filter((h) => !h.entryType || !recorded.has(`${h.entryType}:${h.method.id}`))
  const graph = new Graph({ code, entryPoints, records, files: problems, ...(options.maxDepth === undefined ? {} : { maxDepth: options.maxDepth }) })
  const timings = { filesRead, extractMs: extracted - started, graphMs: performance.now() - extracted }
  return new Analysis(root, options.wasmDir, languages, sources, files, code, records, graph, timings, problem)
}

/** Matches records against the current code: follows moved lines, marks what needs another look. */
function applyRecords(root: string, code: Codebase, entries: CodeRecord[]): AppliedRecord[] {
  const endpointIds = new Set(code.entryPoints.map((e) => e.id))
  const texts = new Map<string, string[]>()
  const linesOf = (file: string): string[] => {
    let lines = texts.get(file)
    if (!lines) texts.set(file, (lines = splitLines(readSource(root, file).text)))
    return lines
  }
  return entries.map((r): AppliedRecord => {
    const evidence = code.function(evidenceOf(r))
    const cls = r.type === 'checked' ? code.owner(r.method) : undefined
    // It is about the declaration. As below, the map tells which gaps, if any.
    if (cls) return { ...r, file: cls.file, line: snippetAt(linesOf(cls.file), cls.line) === r.snippet ? cls.line : 0, status: 'stale', gaps: [] }
    if (!evidence || (r.type === 'link' && !code.function(r.to))) return { ...r, status: 'broken' }
    const { file } = evidence
    const lines = linesOf(file)
    if (r.type === 'entry') {
      const known = r.appliesTo.every((id) => id === '*' || endpointIds.has(id))
      return { ...r, file, line: evidence.line, status: known && rangeHash(lines, evidence) === r.hash ? 'ok' : 'stale' }
    }
    const line = findSnippet(lines, evidence, r.snippet, r.line)
    // The map tells which gaps it is about, if any. Who calls a method is asked again when the method does something else.
    if (r.type === 'checked') return { ...r, file, line: line ?? 0, status: 'stale', about: rangeHash(lines, evidence) === r.hash ? r.about : r.about.filter((q) => q !== WHO_CALLS) }
    return { ...r, file, line: line ?? evidence.line, status: line === null ? 'stale' : 'ok' }
  })
}

const reference = ({ id, http, path }: EndpointRef): EndpointRef => ({ id, http, path })

/** The finished map and the questions that can be asked of it. */
export class Analysis {
  readonly summary: ProjectSummary

  constructor(
    readonly root: string,
    readonly wasmDir: string,
    readonly languages: readonly Language[],
    readonly sources: SourceFile[],
    private readonly files: Set<string>,
    /** The code itself, to look things up. */
    readonly code: Codebase,
    readonly records: AppliedRecord[],
    readonly graph: Graph,
    readonly timings: Timings,
    storeProblem?: StoreProblem,
  ) {
    this.summary = {
      name: basename(root),
      stats: {
        endpoints: graph.endpoints.length,
        counts: Object.assign({}, ...code.parts.filter((p) => Object.values(p.counts).some(Boolean)).map((p) => p.counts)) as ProjectStats['counts'],
        files: files.size,
      },
      endpoints: graph.endpoints,
      gaps: graph.gaps,
      annotations: records.map(({ hash: _, ...r }) => r),
      ...(storeProblem ? { storeProblem } : {}),
    }
  }

  flow(endpoint: string): Flow {
    return this.graph.flow(endpoint)
  }

  reach(node: string): EndpointRef[] {
    return this.graph.reach(node).map(reference)
  }

  table(id: string): TableInfo | null {
    return this.graph.table(id)
  }

  /** What the code changed since the last commit, or since it left a branch, affects. */
  impact(base: string): Promise<Impact> {
    return impactOf(this, base)
  }

  /** Finds services, mappers, SQL, tables and types by name or file. */
  find(text: string, limit = 40): FoundCode {
    const wanted = text.trim().toLowerCase()
    if (!wanted) return { items: [], total: 0 }
    /** Names that begin with the text come first, then names that contain it, then matches in the file or package. */
    const rank = (x: TypeRef & { sub?: string }): number => {
      const at = x.label.toLowerCase().indexOf(wanted)
      if (at >= 0) return at === 0 ? 0 : 1
      return `${x.sub ?? ''} ${x.file}`.toLowerCase().includes(wanted) ? 2 : -1
    }
    const found = this.graph
      .items()
      .map((x) => ({ x, rank: rank(x) }))
      .filter((f) => f.rank >= 0)
      .sort((a, b) => a.rank - b.rank || a.x.label.localeCompare(b.x.label))
    const items = found.slice(0, limit).map(({ x: { id, kind, label, file, line, sub } }) => ({ id, kind, label, file, line, ...(sub ? { sub } : {}) }))
    return { items, total: found.length }
  }

  /** Only files that took part in the analysis may be read or opened for the user. */
  hasFile(file: string): boolean {
    return this.files.has(file)
  }

  methodAt(file: string, line: number): MethodHit | null {
    const m = this.code.functionAt(file, line)
    if (!m) return null
    const id = `m:${m.id}`
    return { id, label: `${m.owner.name}.${m.name}`, handles: this.graph.handledBy(m).map(reference), reach: this.reach(id) }
  }

  /** The methods of a file that handle an endpoint. */
  entryMethods(file: string): MethodLine[] {
    const methods = new Set(this.graph.handlers().filter((m) => m.file === file))
    return [...methods].map(({ name, line, start }) => ({ name, line, start }))
  }
}

/** Changes whenever a source file or the record file changes; used to tell whether the map is out of date. */
export const fingerprint = (sources: SourceFile[]): string => sources.map((s) => `${s.file}\0${s.mtimeMs}\0${s.size}`).join('\n')
