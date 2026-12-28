import { basename } from 'node:path'
import type { Parser } from 'web-tree-sitter'
import { findEndpoints, type Handler } from './java/endpoints'
import { extractJava } from './java/extract-java'
import { extractMapper } from './java/extract-mapper'
import { Graph, type AppliedRecord } from './graph'
import type { JavaFileData, MapperFileData } from './java/model'
import { Program, type ClassInfo, type MethodInfo } from './java/program'
import { evidenceOf, findSnippet, loadRecords, rangeHash, snippetAt, WHO_CALLS, type CodeRecord, type StoreProblem } from './records'
import { Resolver } from './java/resolver'
import { listSources, loadSource, readAhead, readSource, splitLines, type SourceFile, type SourceText } from './source-files'
import { createJavaParser } from './java/syntax'
import { findTriggers } from './java/triggers'
import { impactOf } from './impact'
import type { EndpointRef, FileProblem, Flow, FoundCode, Impact, MethodHit, MethodLine, Progress, ProjectSummary, TableInfo, TypeRef } from './types'

export interface AnalyzeOptions {
  /** Folder that holds web-tree-sitter.wasm and tree-sitter-java.wasm. */
  wasmDir: string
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
  java?: JavaFileData
  mapper?: MapperFileData
}
export type FileCache = Map<string, ExtractedFile>

export interface Timings {
  filesRead: number
  /** Reading and parsing files. */
  extractMs: number
  graphMs: number
}

const YIELD_EVERY_MS = 30
const REPORT_EVERY_MS = 100
const nextTurn = (): Promise<void> => new Promise((done) => setImmediate(done))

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

function extract(parser: Parser, { file, mtimeMs, size }: SourceFile, source: SourceText | Error): ExtractedFile {
  const problems: FileProblem[] = []
  const done = (data?: Pick<ExtractedFile, 'java' | 'mapper'>): ExtractedFile => ({ mtimeMs, size, problems, ...data })
  try {
    if (source instanceof Error) throw source
    const { text, utf8 } = source
    if (!file.endsWith('.java')) {
      const mapper = text.includes('<mapper') ? extractMapper(file, text) : null
      if (!mapper) return done()
      if (!utf8) problems.push({ file, reason: 'encoding' })
      return done({ mapper })
    }
    const java = extractJava(parser, file, text)
    if (java.syntaxErrorLine !== undefined) problems.push({ file, reason: 'syntax', line: java.syntaxErrorLine })
    if (!utf8) problems.push({ file, reason: 'encoding' })
    return done({ java })
  } catch (e) {
    // The message of a file system error holds the full path; its code says enough.
    const detail = e instanceof Error ? ((e as NodeJS.ErrnoException).code ?? e.message.split('\n')[0] ?? '') : String(e)
    problems.push({ file, reason: 'read', detail })
    return done()
  }
}

/** Brings the cache in line with the files on disk: reads new and changed files, forgets deleted ones. */
async function updateCache(cache: FileCache, sources: SourceFile[], root: string, wasmDir: string, report: (p: Progress) => void): Promise<number> {
  const listed = new Set(sources.map((s) => s.file))
  for (const file of cache.keys()) if (!listed.has(file)) cache.delete(file)
  const changed = sources.filter((s) => {
    const known = cache.get(s.file)
    // A file that could not be read may be readable now, without having changed.
    return !known || known.mtimeMs !== s.mtimeMs || known.size !== s.size || known.problems.some((p) => p.reason === 'read')
  })
  if (!changed.length) return 0
  const parser = await createJavaParser(wasmDir)
  try {
    let lastYield = performance.now()
    const load = async (s: SourceFile): Promise<{ s: SourceFile; source: SourceText | Error }> => ({
      s,
      source: await loadSource(root, s.file).catch((e: unknown) => (e instanceof Error ? e : new Error(String(e)))),
    })
    let done = 0
    report({ phase: 'read', done, total: changed.length, at: changed[0]?.file ?? '' })
    for await (const { s, source } of readAhead(changed, load)) {
      // Before parsing, so that a file that takes long is the one named.
      report({ phase: 'read', done: done++, total: changed.length, at: s.file })
      cache.set(s.file, extract(parser, s, source))
      if (performance.now() - lastYield > YIELD_EVERY_MS) {
        await nextTurn()
        lastYield = performance.now()
      }
    }
  } finally {
    parser.delete()
  }
  return changed.length
}

/** Analyses a project folder. Yields between files so that the calling thread can answer messages. */
export async function analyze(root: string, options: AnalyzeOptions): Promise<Analysis> {
  const started = performance.now()
  const report = throttle(options.onProgress)
  const sources = await listSources(root, (at, folders, files) => report({ phase: 'scan', folders, files, at }))
  const cache = options.cache ?? new Map<string, ExtractedFile>()
  const filesRead = await updateCache(cache, sources, root, options.wasmDir, report)
  const java: JavaFileData[] = []
  const mappers: MapperFileData[] = []
  const problems: FileProblem[] = []
  const files = new Set<string>()
  for (const { file } of sources) {
    const known = cache.get(file)
    if (!known) continue
    problems.push(...known.problems)
    if (known.java) java.push(known.java)
    if (known.mapper) mappers.push(known.mapper)
    if (known.java || known.mapper) files.add(file)
  }
  const extracted = performance.now()
  report({ phase: 'build', files: files.size })
  const program = new Program(java, mappers)
  const found = [...findEndpoints(program), ...findTriggers(program)]
  const { entries, problem } = loadRecords(root)
  const records = applyRecords(root, program, found, entries)
  // Someone may have recorded a job or listener already: that record, with its name and evidence, is shown instead.
  const recorded = new Set(records.map((r) => (r.type === 'entry' && r.status !== 'broken' ? `${r.entryType}:${r.method}` : '')))
  const handlers = found.filter((h) => !h.entryType || !recorded.has(`${h.entryType}:${h.method.id}`))
  const graph = new Graph({ program, resolver: new Resolver(program), handlers, records, files: problems, ...(options.maxDepth === undefined ? {} : { maxDepth: options.maxDepth }) })
  const timings = { filesRead, extractMs: extracted - started, graphMs: performance.now() - extracted }
  return new Analysis(root, options.wasmDir, sources, files, program, records, graph, timings, problem)
}

/** Matches records against the current code: follows moved lines, marks what needs another look. */
function applyRecords(root: string, program: Program, handlers: Handler[], entries: CodeRecord[]): AppliedRecord[] {
  const endpointIds = new Set(handlers.map((h) => h.id))
  const texts = new Map<string, string[]>()
  const linesOf = (file: string): string[] => {
    let lines = texts.get(file)
    if (!lines) texts.set(file, (lines = splitLines(readSource(root, file).text)))
    return lines
  }
  return entries.map((r): AppliedRecord => {
    const evidence = program.methodById.get(evidenceOf(r))
    const cls = r.type === 'checked' ? program.classById.get(r.method) : undefined
    // It is about the declaration. As below, the map tells which gaps, if any.
    if (cls) return { ...r, file: cls.file, line: snippetAt(linesOf(cls.file), cls.line) === r.snippet ? cls.line : 0, status: 'stale', gaps: [] }
    if (!evidence || (r.type === 'link' && !program.methodById.has(r.to))) return { ...r, status: 'broken' }
    const { file } = evidence.owner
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
    readonly sources: SourceFile[],
    private readonly files: Set<string>,
    readonly program: Program,
    readonly records: AppliedRecord[],
    readonly graph: Graph,
    readonly timings: Timings,
    storeProblem?: StoreProblem,
  ) {
    const roles: Record<string, number> = {}
    for (const c of program.classes) roles[program.role(c)] = (roles[program.role(c)] ?? 0) + 1
    this.summary = {
      name: basename(root),
      stats: {
        javaClasses: program.classes.length,
        mapperXml: program.namespaces.size,
        xmlStatements: program.statements.size,
        endpoints: graph.endpoints.length,
        roles,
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
    let best: MethodInfo | undefined
    for (const c of this.program.classes) {
      if (c.file !== file) continue
      for (const m of c.methods) {
        if (line >= m.start && line <= m.endLine && (!best || m.endLine - m.start < best.endLine - best.start)) best = m
      }
    }
    if (!best) return null
    const id = `m:${best.id}`
    return { id, label: `${best.owner.name}.${best.name}`, handles: this.graph.handledBy(best).map(reference), reach: this.reach(id) }
  }

  /** The class that is declared at a line. */
  classAt(file: string, line: number): ClassInfo | undefined {
    return this.program.classes.find((c) => c.file === file && c.line === line)
  }

  /** The methods of a file that handle an endpoint. */
  entryMethods(file: string): MethodLine[] {
    const methods = new Set(this.graph.handlers().filter((m) => m.owner.file === file))
    return [...methods].map(({ name, line, start }) => ({ name, line, start }))
  }

  classesNamed(name: string): ClassInfo[] {
    return this.program.classesNamed(name)
  }
}

/** Changes whenever a source file or the record file changes; used to tell whether the map is out of date. */
export const fingerprint = (sources: SourceFile[]): string => sources.map((s) => `${s.file}\0${s.mtimeMs}\0${s.size}`).join('\n')
