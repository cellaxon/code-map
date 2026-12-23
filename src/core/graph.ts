import { stringValue, type Handler } from './endpoints'
import type { AnnotationData } from './model'
import { selfType, SQL_ANNOTATIONS, type ClassInfo, type MethodInfo, type Program, type Role, type RType } from './program'
import type { CodeRecord, EntryRecord, LinkRecord } from './records'
import { accepts, WRITE_NAME, type Resolver, type ResolvedCall, type Terminal } from './resolver'
import type {
  EndpointInfo,
  EntryCandidate,
  FileProblem,
  Flow,
  FlowEdge,
  FlowNode,
  Gaps,
  NodeKind,
  RecordStatus,
  UncertainItem,
  UnusedStatement,
} from './types'

const WRAPPERS = new Set([
  'ResponseEntity', 'List', 'Set', 'Collection', 'Page', 'Slice', 'Optional', 'Mono', 'Flux', 'CompletableFuture', 'Iterable', 'HttpEntity', 'Callable', 'DeferredResult',
])
/** Parameters bound from something other than the request body or form. */
const NOT_A_SPEC = new Set(['AuthenticationPrincipal', 'PathVariable', 'RequestHeader', 'CookieValue'])

export const DEFAULT_MAX_DEPTH = 40

/** A record after it was matched against the current code. */
export type AppliedRecord = CodeRecord & { status: RecordStatus }

export interface GraphInput {
  program: Program
  resolver: Resolver
  handlers: Handler[]
  records: AppliedRecord[]
  files: FileProblem[]
  maxDepth?: number
}
export interface Graph {
  endpoints: EndpointInfo[]
  flows: Map<string, Flow>
  /** Node ID to the endpoints whose path contains it. */
  reach: Map<string, Set<string>>
  gaps: Gaps
}

interface Entry {
  info: Omit<EndpointInfo, 'nodes' | 'writes' | 'uncertain' | 'data'>
  method: MethodInfo
  record?: EntryRecord & { status: RecordStatus }
}
interface MethodFacts {
  calls: ResolvedCall[]
  links: AppliedLink[]
}
type AppliedLink = LinkRecord & { status: RecordStatus }
type Provenance = Pick<FlowEdge, 'source' | 'annId' | 'stale' | 'confirmed'>

const simple = (fqn: string): string => fqn.slice(fqn.lastIndexOf('.') + 1)
const fileName = (path: string): string => path.slice(path.lastIndexOf('/') + 1)
const nodeId = (m: MethodInfo): string => `m:${m.id}`
const provenance = (r: AppliedRecord): Provenance => ({ source: 'agent', annId: r.id, ...(r.status === 'stale' ? { stale: true } : {}), ...(r.confirmed ? { confirmed: true } : {}) })

export function buildGraph(input: GraphInput): Graph {
  return new GraphBuilder(input).build()
}

class GraphBuilder {
  private readonly program: Program
  private readonly facts = new Map<MethodInfo, MethodFacts>()
  private readonly reachesData: Set<MethodInfo>
  private readonly flows = new Map<string, Flow>()
  private readonly reach = new Map<string, Set<string>>()

  constructor(private readonly input: GraphInput) {
    this.program = input.program
    const links = new Map<string, AppliedLink[]>()
    for (const r of input.records) {
      if (r.type !== 'link' || r.status === 'broken') continue
      const list = links.get(r.from)
      if (list) list.push(r)
      else links.set(r.from, [r])
    }
    for (const cls of this.program.classes) {
      for (const m of cls.methods) {
        if (m.hasBody) this.facts.set(m, { calls: input.resolver.calls(m), links: links.get(m.id) ?? [] })
      }
    }
    this.reachesData = this.computeReachesData()
  }

  build(): Graph {
    const entries = this.entries()
    for (const e of entries) this.flows.set(e.info.id, new FlowBuilder(this, e).build())
    this.mergeAppliedEntries(entries)
    for (const [id, flow] of this.flows) {
      for (const n of flow.nodes) for (const key of [n.id, ...(n.types ?? []).map((t) => t.id)]) this.addReach(key, id)
    }
    return {
      endpoints: entries.map(({ info }) => {
        const flow = this.flows.get(info.id) ?? { nodes: [], edges: [] }
        return {
          ...info,
          nodes: flow.nodes.length,
          writes: flow.nodes.some((n) => n.op === 'write'),
          uncertain: flow.nodes.some((n) => n.uncertain) || flow.edges.some((e) => e.uncertain),
          data: flow.nodes.some((n) => n.kind === 'sql' || n.kind === 'entity'),
        }
      }),
      flows: this.flows,
      reach: this.reach,
      gaps: this.gaps(),
    }
  }

  private addReach(node: string, endpoint: string): void {
    const set = this.reach.get(node)
    if (set) set.add(endpoint)
    else this.reach.set(node, new Set([endpoint]))
  }

  private entries(): Entry[] {
    const out: Entry[] = this.input.handlers.map((h) => ({
      method: h.method,
      info: { id: h.id, http: h.http, path: h.path, pathLiteral: h.pathLiteral, handler: `${h.controller.name}.${h.method.name}`, file: h.method.owner.file, line: h.method.line },
    }))
    for (const r of this.input.records) {
      if (r.type !== 'entry' || r.status === 'broken') continue
      const method = this.program.methodById.get(r.method)
      if (!method) continue
      const { source, annId, stale, confirmed } = provenance(r)
      out.push({
        method,
        record: r,
        info: {
          id: `ep:${r.id}`,
          http: r.entryType.toUpperCase(),
          path: r.name,
          pathLiteral: true,
          handler: `${method.owner.name}.${method.name}`,
          file: method.owner.file,
          line: method.line,
          ...(source ? { source } : {}),
          ...(annId ? { annId } : {}),
          ...(stale ? { stale } : {}),
          ...(confirmed ? { confirmed } : {}),
        },
      })
    }
    return out
  }

  // --- facts about methods ---------------------------------------------------------------------------

  factsOf(m: MethodInfo): MethodFacts | undefined {
    return this.facts.get(m)
  }

  maxDepth(): number {
    return this.input.maxDepth ?? DEFAULT_MAX_DEPTH
  }

  leadsToData(m: MethodInfo): boolean {
    return this.reachesData.has(m)
  }

  /** Either a method to follow or a data access endpoint. */
  linkTarget(l: LinkRecord): { method?: MethodInfo; terminal?: Terminal } {
    const method = this.program.methodById.get(l.to)
    if (!method) return {}
    const role = this.program.role(method.owner)
    return role === 'mapper' || role === 'repository' ? { terminal: { kind: role, cls: method.owner, decl: method } } : { method }
  }

  private calleesOf(f: MethodFacts): MethodInfo[] {
    return [...f.calls.flatMap((c) => c.targets), ...f.links.flatMap((l) => this.linkTarget(l).method ?? [])]
  }

  private dataOf(f: MethodFacts): string[] {
    const names: string[] = []
    const add = (t: Terminal | undefined, name: string): void => {
      if (t?.kind === 'mapper' || t?.kind === 'repository') names.push(`${t.cls.name}.${name}`)
      else if (t?.kind === 'jdbc') names.push(`${t.api}.${name}`)
    }
    for (const c of f.calls) add(c.terminal, c.name)
    for (const l of f.links) {
      const t = this.linkTarget(l).terminal
      if (t && t.kind !== 'jdbc' && t.kind !== 'missing') add(t, t.decl?.name ?? '')
    }
    return names
  }

  private computeReachesData(): Set<MethodInfo> {
    const callers = new Map<MethodInfo, MethodInfo[]>()
    const queue: MethodInfo[] = []
    for (const [m, f] of this.facts) {
      if (this.dataOf(f).length) queue.push(m)
      for (const c of this.calleesOf(f)) {
        const list = callers.get(c)
        if (list) list.push(m)
        else callers.set(c, [m])
      }
    }
    const seen = new Set(queue)
    for (let m = queue.pop(); m; m = queue.pop()) {
      for (const c of callers.get(m) ?? []) {
        if (seen.has(c)) continue
        seen.add(c)
        queue.push(c)
      }
    }
    return seen
  }

  /**
   * Project methods a call on an unknown receiver could mean, limited to those that lead to data. Calls
   * that cannot matter to the map (library chains, getters) therefore stay out of the list of gaps.
   */
  suspects(c: ResolvedCall, m: MethodInfo, index: number): string[] {
    if (!c.unknownReceiver) return []
    const argc = m.calls[index]?.argc ?? -1
    const hits = (this.program.methodsByName.get(c.name) ?? []).filter((x) => {
      if (!accepts(x, argc)) return false
      const role = this.program.role(x.owner)
      return role === 'mapper' || role === 'repository' || this.reachesData.has(x)
    })
    return [...new Set(hits.map((x) => `${x.owner.name}.${x.name}`))]
  }

  // --- nodes -------------------------------------------------------------------------------------------

  methodNode(m: MethodInfo): Omit<FlowNode, 'depth'> {
    return { id: nodeId(m), kind: this.program.role(m.owner), label: `${m.owner.name}.${m.name === '<init>' ? 'new' : m.name}`, sub: m.owner.unit.pkg, file: m.owner.file, line: m.line }
  }

  private classNode(cls: ClassInfo, kind: 'entity' | 'dto'): Omit<FlowNode, 'depth'> {
    const node = { id: `${kind}:${cls.id}`, kind, label: cls.name, file: cls.file, line: cls.line }
    if (kind === 'dto') return { ...node, sub: cls.unit.pkg }
    const table = cls.annotations.find((a) => a.name === 'Table')
    const name = (table?.args.name ?? table?.args.value)?.[0]
    return { ...node, note: 'entity', ...(name ? { sub: stringValue(name).text } : {}) }
  }

  /** Entities and DTOs named in a type, looking through collections and wrappers. */
  specNodes(t: RType): Omit<FlowNode, 'depth'>[] {
    const out: Omit<FlowNode, 'depth'>[] = []
    const visit = (x: RType): void => {
      if (x.cls && !WRAPPERS.has(x.base)) {
        const role = this.program.role(x.cls)
        const kind = role === 'entity' ? 'entity' : role === 'class' && x.cls.kind !== 'interface' && x.cls.kind !== 'annotation' ? 'dto' : null
        if (kind) out.push({ ...this.classNode(x.cls, kind), ...(x.candidates ? { uncertain: true, note: 'ambiguousClass' as const } : {}) })
      }
      x.args.forEach(visit)
    }
    visit(t)
    return out
  }

  signatureTypes(m: MethodInfo): Omit<FlowNode, 'depth'>[] {
    return [...m.params.map((p) => p.type), m.ret].filter(Boolean).flatMap((t) => this.specNodes(this.program.resolveType(t, m.owner, m)))
  }

  repositoryEntity(cls: ClassInfo): RType | null {
    return this.program.repositoryEntity(cls)
  }
  entityNode(cls: ClassInfo): Omit<FlowNode, 'depth'> {
    return this.classNode(cls, 'entity')
  }
  statement(cls: ClassInfo, name: string, decl?: MethodInfo) {
    const { statements } = this.program
    return statements.get(`${cls.fqn}#${name}`) ?? (decl && statements.get(`${decl.owner.fqn}#${name}`))
  }
  paramSpecs(m: MethodInfo): Omit<FlowNode, 'depth'>[] {
    return m.params
      .filter((p) => !p.annotations.some((a) => NOT_A_SPEC.has(a)))
      .flatMap((p) => this.specNodes(this.program.resolveType(p.type, m.owner, m)))
  }
  returnSpecs(m: MethodInfo): Omit<FlowNode, 'depth'>[] {
    return m.ret ? this.specNodes(this.program.resolveType(m.ret, m.owner, m)) : []
  }

  // --- added entry points that run as part of other endpoints ------------------------------------------

  private mergeAppliedEntries(entries: Entry[]): void {
    for (const { info, method, record } of entries) {
      const sub = record?.appliesTo.length ? this.flows.get(info.id) : undefined
      if (!record || !sub) continue
      for (const target of entries) {
        if (target.record || !record.appliesTo.some((p) => p === '*' || p === target.info.id)) continue
        const flow = this.flows.get(target.info.id)
        if (!flow) continue
        const nodes = new Set(flow.nodes.map((n) => n.id))
        for (const n of sub.nodes) if (n.kind !== 'endpoint' && !nodes.has(n.id)) flow.nodes.push({ ...n })
        const edges = new Set(flow.edges.map((e) => `${e.from}>${e.to}`))
        for (const e of sub.edges) if (e.from !== info.id && !edges.has(`${e.from}>${e.to}`)) flow.edges.push({ ...e })
        flow.edges.push({ from: target.info.id, to: nodeId(method), via: `${info.http}: ${info.path}`, ...provenance(record) })
      }
    }
  }

  // --- what the map does not know ----------------------------------------------------------------------

  private gaps(): Gaps {
    const uncertain = new Map<string, UncertainItem>()
    const labels = new Map<string, FlowNode>()
    for (const f of this.flows.values()) {
      for (const n of f.nodes) {
        labels.set(n.id, n)
        if (n.uncertain && n.kind !== 'endpoint') uncertain.set(n.id, { label: n.label, note: n.note ?? 'unknownReceiver', file: n.file, line: n.line, ...(n.sub ? { detail: n.sub } : {}) })
      }
    }
    for (const f of this.flows.values()) {
      for (const e of f.edges) {
        const from = labels.get(e.from)
        const to = labels.get(e.to)
        if (!e.uncertain || !e.note || !from || !to || to.uncertain) continue
        // One item per call site, listing what it could mean.
        const key = `${e.from}:${e.line}:${e.note}:${to.label.split('.').pop()}`
        const item = uncertain.get(key)
        if (!item) uncertain.set(key, { label: `${from.label} → ${to.label}`, note: e.note, file: from.file, line: e.line ?? from.line })
        else if (!item.label.split(/ → |, /).includes(to.label)) item.label += `, ${to.label}`
      }
    }
    return {
      entryCandidates: this.entryCandidates(),
      uncertain: [...uncertain.values()],
      broken: this.input.records.filter((r) => r.status === 'broken').map((r) => r.id),
      stale: this.input.records.filter((r) => r.status === 'stale').map((r) => r.id),
      files: this.input.files,
      unusedStatements: this.unusedStatements(),
    }
  }

  /** Methods that lead to data access but that no known entry point reaches and nothing calls. */
  private entryCandidates(): EntryCandidate[] {
    const called = new Set<MethodInfo>()
    for (const [m, f] of this.facts) for (const c of this.calleesOf(f)) if (c !== m) called.add(c)
    const out: EntryCandidate[] = []
    for (const m of this.facts.keys()) {
      if (called.has(m) || !this.reachesData.has(m) || this.reach.has(nodeId(m))) continue
      const data = [...this.dataBelow(m)]
      const names = (list: AnnotationData[]): string[] => list.map((a) => `@${a.name}`)
      out.push({
        id: m.id,
        class: m.owner.fqn,
        method: m.name,
        file: m.owner.file,
        line: m.line,
        annotations: [...names(m.owner.annotations), ...names(m.annotations)],
        supers: [...(m.owner.superclass ? [m.owner.superclass] : []), ...m.owner.interfaces],
        reaches: data.slice(0, 8),
        reachCount: data.length,
      })
    }
    return out
  }

  private dataBelow(start: MethodInfo): Set<string> {
    const seen = new Set([start])
    const data = new Set<string>()
    for (const m of seen) {
      const f = this.facts.get(m)
      if (!f) continue
      for (const d of this.dataOf(f)) data.add(d)
      for (const c of this.calleesOf(f)) seen.add(c)
    }
    return data
  }

  private unusedStatements(): UnusedStatement[] {
    const used = new Set<unknown>()
    for (const f of this.facts.values()) {
      const terminals = [...f.calls.map((c) => ({ t: c.terminal, name: c.name })), ...f.links.map((l) => ({ t: this.linkTarget(l).terminal, name: this.program.methodById.get(l.to)?.name ?? '' }))]
      for (const { t, name } of terminals) if (t?.kind === 'mapper') used.add(this.statement(t.cls, name, t.decl))
    }
    return [...this.program.statements.values()]
      .filter((s) => !used.has(s))
      .map((s) => ({ statement: `${simple(s.namespace)}.${s.id}`, file: s.file, line: s.line }))
  }
}

/** Builds the path of one endpoint, breadth first so that every node gets its shortest depth. */
class FlowBuilder {
  private readonly nodes = new Map<string, FlowNode>()
  private readonly edges = new Map<string, FlowEdge>()
  private readonly methods = new Map<string, MethodInfo>()
  private readonly queue: { m: MethodInfo; depth: number }[] = []

  constructor(
    private readonly graph: GraphBuilder,
    private readonly entry: Entry,
  ) {}

  build(): Flow {
    const { info, method, record } = this.entry
    this.use(
      {
        id: info.id,
        kind: 'endpoint',
        label: `${info.http} ${info.path}`,
        file: info.file,
        line: info.line,
        ...(info.pathLiteral ? {} : { uncertain: true, note: 'pathConstant' as const }),
        ...(record ? provenance(record) : {}),
      },
      0,
    )
    const handler = this.follow(method, 1)
    this.edge(info.id, handler, {})
    for (let next = this.queue.shift(); next; next = this.queue.shift()) this.expand(next.m, next.depth)
    this.addSpecs(method, handler)
    this.dropHelpers(handler)
    this.addTypes()
    return { nodes: [...this.nodes.values()], edges: [...this.edges.values()] }
  }

  private use(n: Omit<FlowNode, 'depth'>, depth: number): string {
    if (!this.nodes.has(n.id)) this.nodes.set(n.id, { ...n, depth })
    return n.id
  }

  private edge(from: string, to: string, extra: Omit<FlowEdge, 'from' | 'to'>): void {
    const key = `${from}>${to}`
    const known = this.edges.get(key)
    // Several calls between the same two methods: a certain one settles it.
    if (!known || (known.uncertain && !extra.uncertain && !extra.source)) this.edges.set(key, { from, to, ...extra })
  }

  private follow(m: MethodInfo, depth: number): string {
    const id = nodeId(m)
    if (!this.nodes.has(id)) {
      this.use(this.graph.methodNode(m), depth)
      this.methods.set(id, m)
      this.queue.push({ m, depth })
    }
    return id
  }

  private flag(id: string, note: FlowNode['note']): void {
    const n = this.nodes.get(id)
    if (n && !n.uncertain) Object.assign(n, { uncertain: true, note })
  }

  private expand(m: MethodInfo, depth: number): void {
    const id = nodeId(m)
    const facts = this.graph.factsOf(m)
    if (!facts) return
    if (depth >= this.graph.maxDepth()) {
      if (this.graph.leadsToData(m)) this.flag(id, 'depthLimit')
      return
    }
    let jdbc = 0
    let unknown = 0
    facts.calls.forEach((call, i) => {
      const doubt = call.doubt ? { uncertain: true, note: call.doubt } : {}
      for (const t of call.targets) {
        if (t === m) continue
        const to = this.follow(t, depth + 1)
        this.edge(id, to, { line: call.line, ...doubt })
        if (call.noImpl) this.flag(to, 'noImpl')
      }
      if (call.terminal) this.attach(id, m, call.terminal, call.name, call.line, depth, doubt, call.terminal.kind === 'jdbc' ? jdbc++ : 0)
      const suspects = this.graph.suspects(call, m, i)
      if (suspects.length) {
        const to = this.use(
          {
            id: `unknown:${m.id}:${unknown++}`,
            kind: 'unknown',
            label: `?.${call.name}`,
            sub: suspects.slice(0, 3).join(', ') + (suspects.length > 3 ? ', …' : ''),
            note: 'unknownReceiver',
            file: m.owner.file,
            line: call.line,
            uncertain: true,
          },
          depth + 1,
        )
        this.edge(id, to, { uncertain: true, note: 'unknownReceiver', line: call.line })
      }
    })
    for (const l of facts.links) {
      const t = this.graph.linkTarget(l)
      if (t.method) this.edge(id, this.follow(t.method, depth + 1), { line: l.line, ...provenance(l) })
      if (t.terminal && 'decl' in t.terminal) this.attach(id, m, t.terminal, t.terminal.decl?.name ?? '', l.line, depth, provenance(l), 0)
    }
  }

  private attach(from: string, m: MethodInfo, t: Terminal, name: string, line: number, depth: number, extra: Omit<FlowEdge, 'from' | 'to'>, nth: number): void {
    const here = { file: m.owner.file, line }
    if (t.kind === 'missing') {
      const to = this.use({ id: `missing:${m.id}>${t.fqn}#${name}`, kind: 'unknown', label: `${t.type}.${name}`, sub: t.fqn, note: 'missingSource', ...here, uncertain: true }, depth + 1)
      this.edge(from, to, { uncertain: true, note: 'missingSource', line })
      return
    }
    if (t.kind === 'jdbc') {
      const to = this.use({ id: `jdbc:${m.id}:${nth}`, kind: 'sql', label: `${t.api}.${name}`, note: 'jdbc', ...here, op: t.op }, depth + 1)
      this.edge(from, to, { line, ...extra })
      return
    }
    const { cls, decl } = t
    const params = decl ? decl.id.slice(decl.id.indexOf('(')) : '(?)'
    const method = `${cls.id}#${name}${params}`
    const at = { file: decl?.owner.file ?? cls.file, line: decl?.line ?? cls.line }
    if (t.kind === 'mapper') {
      const to = this.use({ id: `m:${method}`, kind: 'mapper', label: `${cls.name}.${name}`, sub: cls.unit.pkg, ...at }, depth + 1)
      this.edge(from, to, { line, ...extra })
      const xml = this.graph.statement(cls, name, decl)
      const annotation = decl?.annotations.find((a) => SQL_ANNOTATIONS[a.name])
      if (xml) {
        const sql = this.use(
          { id: `sql:${xml.namespace}#${xml.id}`, kind: 'sql', label: `<${xml.tag} id="${xml.id}">`, sub: fileName(xml.file), file: xml.file, line: xml.line, op: xml.tag === 'select' ? 'read' : 'write' },
          depth + 2,
        )
        this.edge(to, sql, {})
      } else if (annotation) {
        const op = SQL_ANNOTATIONS[annotation.name]
        const sql = this.use({ id: `sql:${method}@`, kind: 'sql', label: `@${annotation.name}`, sub: fileName(at.file), file: at.file, line: annotation.line, ...(op ? { op } : {}) }, depth + 2)
        this.edge(to, sql, {})
      } else {
        const sql = this.use({ id: `sql?:${method}`, kind: 'sql', label: `${cls.name}.${name}`, note: 'sqlNotFound', ...at, uncertain: true }, depth + 2)
        this.edge(to, sql, { uncertain: true, note: 'sqlNotFound' })
      }
      return
    }
    const has = (n: string): boolean => decl?.annotations.some((a) => a.name === n) ?? false
    const op = has('Modifying') || WRITE_NAME.test(name) ? 'write' : 'read'
    const note = !decl ? 'inheritedMethod' : has('Query') ? 'query' : 'derivedQuery'
    const to = this.use({ id: `m:${method}`, kind: 'repository', label: `${cls.name}.${name}`, note, ...at, op }, depth + 1)
    this.edge(from, to, { line, ...extra })
    const entity = this.graph.repositoryEntity(cls)
    if (entity?.cls) this.edge(to, this.use(this.graph.entityNode(entity.cls), depth + 2), { op })
    else {
      const missing = this.use({ id: `ent?:${cls.id}`, kind: 'entity', label: entity?.base ?? '?', note: 'entityNotFound', file: cls.file, line: cls.line, uncertain: true }, depth + 2)
      this.edge(to, missing, { uncertain: true, note: 'entityNotFound' })
    }
  }

  /** Request and response specifications of the endpoint itself. */
  private addSpecs(m: MethodInfo, handler: string): void {
    const add = (list: Omit<FlowNode, 'depth'>[], io: 'request' | 'response'): void => {
      for (const n of list) {
        const id = this.use({ ...n, io }, 1)
        const node = this.nodes.get(id)
        if (node) node.io ??= io
        if (io === 'request') this.edge(id, handler, { io })
        else this.edge(handler, id, { io })
      }
    }
    add(this.graph.paramSpecs(m), 'request')
    add(this.graph.returnSpecs(m), 'response')
  }

  /** Drops calls into plain classes and entities that lead nowhere (getters, helpers, form objects). */
  private dropHelpers(handler: string): void {
    const incoming = new Map<string, string[]>()
    for (const e of this.edges.values()) {
      const list = incoming.get(e.to)
      if (list) list.push(e.from)
      else incoming.set(e.to, [e.from])
    }
    const isHelper = (n: FlowNode): boolean => n.id !== handler && this.methods.has(n.id) && (n.kind === 'class' || n.kind === 'entity') && !n.uncertain
    // Keep whatever leads to something that is not a helper; helpers that only call each other go too.
    const keep = new Set([...this.nodes.values()].filter((n) => !isHelper(n)).map((n) => n.id))
    for (const id of keep) for (const from of incoming.get(id) ?? []) keep.add(from)
    for (const id of this.nodes.keys()) if (!keep.has(id)) this.nodes.delete(id)
    for (const [key, e] of this.edges) if (!keep.has(e.from) || !keep.has(e.to)) this.edges.delete(key)
  }

  /** Types passed along the path: shown with the node, not as nodes of their own. */
  private addTypes(): void {
    for (const [id, m] of this.methods) {
      const n = this.nodes.get(id)
      if (!n) continue
      const types = new Map(this.graph.signatureTypes(m).map((t) => [t.id, { id: t.id, kind: t.kind, label: t.label, file: t.file, line: t.line }]))
      if (types.size) n.types = [...types.values()]
    }
  }
}

export type { NodeKind, Role }
export { selfType }
