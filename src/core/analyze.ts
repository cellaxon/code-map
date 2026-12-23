import { basename } from 'node:path'
import type { Parser } from 'web-tree-sitter'
import { findEndpoints, type Handler } from './endpoints'
import { CodeMapError } from './errors'
import { extractJava } from './extract-java'
import { extractMapper } from './extract-mapper'
import { buildGraph, type AppliedRecord, type Graph } from './graph'
import type { JavaFileData, MapperFileData } from './model'
import { Program, type ClassInfo, type MethodInfo } from './program'
import { findSnippet, loadRecords, rangeHash, type CodeRecord, type StoreProblem } from './records'
import { Resolver } from './resolver'
import { listSources, readSource, splitLines, type SourceFile } from './source-files'
import { createJavaParser } from './syntax'
import type { EndpointRef, FileProblem, Flow, MethodHit, ProjectSummary } from './types'

export interface AnalyzeOptions {
  /** Folder that holds web-tree-sitter.wasm and tree-sitter-java.wasm. */
  wasmDir: string
  maxDepth?: number
}
export interface Timings {
  /** Reading and parsing files. */
  extractMs: number
  graphMs: number
}

const YIELD_EVERY_MS = 30
const nextTurn = (): Promise<void> => new Promise((done) => setImmediate(done))

/** Analyses a project folder. Yields between files so that the calling thread can answer messages. */
export async function analyze(root: string, options: AnalyzeOptions): Promise<Analysis> {
  const parser = await createJavaParser(options.wasmDir)
  try {
    return await analyzeWith(parser, root, options)
  } finally {
    parser.delete()
  }
}

async function analyzeWith(parser: Parser, root: string, options: AnalyzeOptions): Promise<Analysis> {
  const started = performance.now()
  const sources = listSources(root)
  const java: JavaFileData[] = []
  const mappers: MapperFileData[] = []
  const problems: FileProblem[] = []
  const files = new Set<string>()
  let lastYield = started
  for (const { file } of sources) {
    try {
      const { text, utf8 } = readSource(root, file)
      if (file.endsWith('.java')) {
        const data = extractJava(parser, file, text)
        java.push(data)
        if (data.syntaxErrorLine !== undefined) problems.push({ file, reason: 'syntax', line: data.syntaxErrorLine })
      } else {
        const data = text.includes('<mapper') ? extractMapper(file, text) : null
        if (!data) continue
        mappers.push(data)
      }
      files.add(file)
      if (!utf8) problems.push({ file, reason: 'encoding' })
    } catch (e) {
      problems.push({ file, reason: 'read', detail: e instanceof Error ? e.message.split('\n')[0]?.replaceAll(root, '') ?? '' : String(e) })
    }
    if (performance.now() - lastYield > YIELD_EVERY_MS) {
      await nextTurn()
      lastYield = performance.now()
    }
  }
  const parsed = performance.now()
  const program = new Program(java, mappers)
  const handlers = findEndpoints(program)
  const { entries, problem } = loadRecords(root)
  const records = applyRecords(root, program, handlers, entries)
  const graph = buildGraph({ program, resolver: new Resolver(program), handlers, records, files: problems, ...(options.maxDepth === undefined ? {} : { maxDepth: options.maxDepth }) })
  const timings = { extractMs: parsed - started, graphMs: performance.now() - parsed }
  return new Analysis(root, sources, files, program, records, graph, timings, problem)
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
    const evidence = program.methodById.get(r.type === 'entry' ? r.method : r.from)
    if (!evidence || (r.type === 'link' && !program.methodById.has(r.to))) return { ...r, status: 'broken' }
    const { file } = evidence.owner
    const lines = linesOf(file)
    if (r.type === 'entry') {
      const known = r.appliesTo.every((id) => id === '*' || endpointIds.has(id))
      return { ...r, file, line: evidence.line, status: known && rangeHash(lines, evidence) === r.hash ? 'ok' : 'stale' }
    }
    const line = findSnippet(lines, evidence, r.snippet, r.line)
    return { ...r, file, line: line ?? evidence.line, status: line === null ? 'stale' : 'ok' }
  })
}

/** The finished map and the questions that can be asked of it. */
export class Analysis {
  readonly summary: ProjectSummary

  constructor(
    readonly root: string,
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
    const flow = this.graph.flows.get(endpoint)
    if (!flow) throw new CodeMapError('unknownEndpoint', { id: endpoint })
    return flow
  }

  reach(node: string): EndpointRef[] {
    const ids = this.graph.reach.get(node)
    return ids ? this.graph.endpoints.filter((e) => ids.has(e.id)).map(({ id, http, path }) => ({ id, http, path })) : []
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
    const reach = this.reach(id)
    const own = new Set([...this.graph.endpoints].filter((e) => this.graph.flows.get(e.id)?.edges.some((x) => x.from === e.id && x.to === id && !x.via)).map((e) => e.id))
    return { id, label: `${best.owner.name}.${best.name}`, handles: reach.filter((e) => own.has(e.id)), reach }
  }

  classesNamed(name: string): ClassInfo[] {
    return this.program.classesNamed(name)
  }
}

/** Changes whenever a source file or the record file changes; used to tell whether the map is out of date. */
export const fingerprint = (sources: SourceFile[]): string => sources.map((s) => `${s.file}\0${s.mtimeMs}\0${s.size}`).join('\n')
