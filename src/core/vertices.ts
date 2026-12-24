import { stringValue } from './endpoints'
import { SQL_ANNOTATIONS, type ClassInfo, type MethodInfo, type Program, type RType } from './program'
import type { LinkRecord } from './records'
import { accepts, WRITE_NAME, type ResolvedCall, type Resolver, type Terminal } from './resolver'
import type { FlowEdge, FlowNode, Note, TypeRef } from './types'

const WRAPPERS = new Set([
  'ResponseEntity', 'List', 'Set', 'Collection', 'Page', 'Slice', 'Optional', 'Mono', 'Flux', 'CompletableFuture', 'Iterable', 'HttpEntity', 'Callable', 'DeferredResult',
])
/** Parameters bound from something other than the request body or form. */
const NOT_A_SPEC = new Set(['AuthenticationPrincipal', 'PathVariable', 'RequestHeader', 'CookieValue'])

export type NodeData = Omit<FlowNode, 'depth'>
export type EdgeData = Omit<FlowEdge, 'from' | 'to'>
export interface Arc {
  to: number
  edge: EdgeData
}
export interface Vertex {
  index: number
  node: NodeData
  out: Arc[]
  method?: MethodInfo
}
export type AppliedLink = LinkRecord & { edge: EdgeData }

const fileName = (path: string): string => path.slice(path.lastIndexOf('/') + 1)

/**
 * Everything any path can contain, built once for the project. The path of an endpoint is then the part
 * of it that can be reached from the handler, so shared code is not worked out again for each endpoint.
 */
export class Vertices {
  readonly all: Vertex[] = []
  private readonly byId = new Map<string, Vertex>()
  private readonly calls = new Map<MethodInfo, ResolvedCall[]>()
  private readonly reachesData: Set<MethodInfo>
  private useful: Uint8Array = new Uint8Array(0)
  private readonly typeCache = new Map<Vertex, TypeRef[]>()

  constructor(
    private readonly program: Program,
    resolver: Resolver,
    private readonly links: Map<string, AppliedLink[]>,
  ) {
    for (const cls of program.classes) for (const m of cls.methods) if (m.hasBody) this.calls.set(m, resolver.calls(m))
    this.reachesData = this.computeReachesData()
    for (const m of this.calls.keys()) this.expand(m)
    this.useful = this.computeUseful()
  }

  get(id: string): Vertex | undefined {
    return this.byId.get(id)
  }

  /** False for calls into plain classes and entities that lead nowhere (getters, helpers, form objects). */
  isUseful(index: number): boolean {
    return this.useful[index] === 1
  }

  leadsToData(m: MethodInfo): boolean {
    return this.reachesData.has(m)
  }

  // --- facts about methods -----------------------------------------------------------------------------

  methodsWithBody(): Iterable<MethodInfo> {
    return this.calls.keys()
  }

  callees(m: MethodInfo): MethodInfo[] {
    return [...(this.calls.get(m) ?? []).flatMap((c) => c.targets), ...(this.links.get(m.id) ?? []).flatMap((l) => this.linkTarget(l).method ?? [])]
  }

  /** Data access that happens directly in a method. */
  terminals(m: MethodInfo): { terminal: Terminal; name: string }[] {
    const out: { terminal: Terminal; name: string }[] = []
    for (const c of this.calls.get(m) ?? []) if (c.terminal && c.terminal.kind !== 'missing') out.push({ terminal: c.terminal, name: c.name })
    for (const l of this.links.get(m.id) ?? []) {
      const { terminal } = this.linkTarget(l)
      if (terminal) out.push({ terminal, name: terminal.decl.name })
    }
    return out
  }

  /** Either a method to follow or a mapper or repository method. */
  private linkTarget(l: LinkRecord): { method?: MethodInfo; terminal?: { kind: 'mapper' | 'repository'; cls: ClassInfo; decl: MethodInfo } } {
    const method = this.program.methodById.get(l.to)
    if (!method) return {}
    const role = this.program.role(method.owner)
    return role === 'mapper' || role === 'repository' ? { terminal: { kind: role, cls: method.owner, decl: method } } : { method }
  }

  private computeReachesData(): Set<MethodInfo> {
    const callers = new Map<MethodInfo, MethodInfo[]>()
    const queue: MethodInfo[] = []
    for (const m of this.calls.keys()) {
      if (this.terminals(m).length) queue.push(m)
      for (const c of this.callees(m)) {
        const list = callers.get(c)
        if (list) list.push(m)
        else callers.set(c, [m])
      }
    }
    const seen = new Set(queue)
    for (const m of seen) for (const c of callers.get(m) ?? []) seen.add(c)
    return seen
  }

  private computeUseful(): Uint8Array {
    const incoming: number[][] = this.all.map(() => [])
    for (const v of this.all) for (const a of v.out) incoming[a.to]?.push(v.index)
    const useful = new Uint8Array(this.all.length)
    const isHelper = (v: Vertex): boolean => !!v.method && (v.node.kind === 'class' || v.node.kind === 'entity') && !v.node.uncertain
    const queue = this.all.filter((v) => !isHelper(v)).map((v) => v.index)
    for (const i of queue) useful[i] = 1
    for (let i = queue.pop(); i !== undefined; i = queue.pop()) {
      for (const from of incoming[i] ?? []) {
        if (useful[from]) continue
        useful[from] = 1
        queue.push(from)
      }
    }
    return useful
  }

  // --- building ------------------------------------------------------------------------------------------

  private use(node: NodeData, method?: MethodInfo): Vertex {
    let v = this.byId.get(node.id)
    if (!v) {
      v = { index: this.all.length, node, out: [], ...(method ? { method } : {}) }
      this.all.push(v)
      this.byId.set(node.id, v)
    }
    return v
  }

  private connect(from: Vertex, to: Vertex, edge: EdgeData): void {
    const known = from.out.find((a) => a.to === to.index)
    if (!known) from.out.push({ to: to.index, edge })
    // Several calls between the same two methods: a certain one settles it. So does a record, which then stands
    // for the call it settles; one that needs another look settles nothing.
    else if (known.edge.uncertain && !edge.uncertain) known.edge = { ...(edge.stale ? known.edge : {}), ...edge, ...(edge.source ? { line: known.edge.line } : {}) }
  }

  method(m: MethodInfo): Vertex {
    const id = `m:${m.id}`
    return (
      this.byId.get(id) ??
      this.use({ id, kind: this.program.role(m.owner), label: `${m.owner.name}.${m.name === '<init>' ? 'new' : m.name}`, sub: m.owner.unit.pkg, file: m.owner.file, line: m.line }, m)
    )
  }

  /** Someone has recorded what this call means. */
  private isSettled(m: MethodInfo, call: ResolvedCall): boolean {
    return (this.links.get(m.id) ?? []).some((l) => !l.edge.stale && l.edge.line === call.line && this.program.methodById.get(l.to)?.name === call.name)
  }

  private expand(m: MethodInfo): void {
    const from = this.method(m)
    let jdbc = 0
    let unknown = 0
    this.calls.get(m)?.forEach((call, i) => {
      const doubt = call.doubt ? { uncertain: true, note: call.doubt } : {}
      for (const t of call.targets) {
        if (t === m) continue
        const to = this.method(t)
        this.connect(from, to, { line: call.line, ...doubt })
        if (call.noImpl) this.flag(to, 'noImpl')
      }
      if (call.terminal) this.attach(from, m, call.terminal, call.name, { line: call.line, ...doubt }, call.terminal.kind === 'jdbc' ? jdbc++ : 0)
      const suspects = this.suspects(call, m, i)
      if (!suspects.length) return
      const id = `unknown:${m.id}:${unknown++}`
      if (this.isSettled(m, call)) return
      const to = this.use({
        id,
        kind: 'unknown',
        label: `?.${call.name}`,
        sub: suspects.slice(0, 3).join(', ') + (suspects.length > 3 ? ', …' : ''),
        note: 'unknownReceiver',
        file: m.owner.file,
        line: call.line,
        uncertain: true,
      })
      this.connect(from, to, { uncertain: true, note: 'unknownReceiver', line: call.line })
    })
    for (const l of this.links.get(m.id) ?? []) {
      const t = this.linkTarget(l)
      if (t.method) this.connect(from, this.method(t.method), l.edge)
      else if (t.terminal) this.attach(from, m, t.terminal, t.terminal.decl.name, l.edge, 0)
    }
  }

  private flag(v: Vertex, note: Note): void {
    if (!v.node.uncertain) v.node = { ...v.node, uncertain: true, note }
  }

  /**
   * Project methods a call on an unknown receiver could mean, limited to those that lead to data. Calls
   * that cannot matter to the map (library chains, getters) therefore stay out of the list of gaps.
   */
  private suspects(c: ResolvedCall, m: MethodInfo, index: number): string[] {
    if (!c.unknownReceiver) return []
    const argc = m.calls[index]?.argc ?? -1
    const hits = (this.program.methodsByName.get(c.name) ?? []).filter((x) => {
      if (!accepts(x, argc)) return false
      const role = this.program.role(x.owner)
      return role === 'mapper' || role === 'repository' || this.reachesData.has(x)
    })
    return [...new Set(hits.map((x) => `${x.owner.name}.${x.name}`))]
  }

  private attach(from: Vertex, m: MethodInfo, t: Terminal, name: string, edge: EdgeData, nth: number): void {
    const here = { file: m.owner.file, line: edge.line ?? m.line }
    if (t.kind === 'missing') {
      const to = this.use({ id: `missing:${m.id}>${t.fqn}#${name}`, kind: 'unknown', label: `${t.type}.${name}`, sub: t.fqn, note: 'missingSource', ...here, uncertain: true })
      this.connect(from, to, { ...edge, uncertain: true, note: 'missingSource' })
      return
    }
    if (t.kind === 'jdbc') {
      this.connect(from, this.use({ id: `jdbc:${m.id}:${nth}`, kind: 'sql', label: `${t.api}.${name}`, note: 'jdbc', ...here, op: t.op }), edge)
      return
    }
    const { cls, decl } = t
    const id = `${cls.id}#${name}${decl ? decl.id.slice(decl.id.indexOf('(')) : '(?)'}`
    const known = this.byId.get(`m:${id}`)
    if (known) this.connect(from, known, edge)
    else this.connect(from, t.kind === 'mapper' ? this.mapperMethod(id, cls, name, decl) : this.repositoryMethod(id, cls, name, decl), edge)
  }

  /** The XML statement or the annotation that holds the SQL of a mapper method. */
  statement(cls: ClassInfo, name: string, decl?: MethodInfo) {
    const { statements } = this.program
    return statements.get(`${cls.fqn}#${name}`) ?? (decl && statements.get(`${decl.owner.fqn}#${name}`))
  }

  private mapperMethod(id: string, cls: ClassInfo, name: string, decl?: MethodInfo): Vertex {
    const at = { file: decl?.owner.file ?? cls.file, line: decl?.line ?? cls.line }
    const v = this.use({ id: `m:${id}`, kind: 'mapper', label: `${cls.name}.${name}`, sub: cls.unit.pkg, ...at })
    const xml = this.statement(cls, name, decl)
    const annotation = decl?.annotations.find((a) => SQL_ANNOTATIONS[a.name])
    if (xml) {
      const op = xml.tag === 'select' ? 'read' : 'write'
      this.connect(v, this.use({ id: `sql:${xml.namespace}#${xml.id}`, kind: 'sql', label: `<${xml.tag} id="${xml.id}">`, sub: fileName(xml.file), file: xml.file, line: xml.line, op }), {})
    } else if (annotation) {
      const op = SQL_ANNOTATIONS[annotation.name]
      this.connect(v, this.use({ id: `sql:${id}@`, kind: 'sql', label: `@${annotation.name}`, sub: fileName(at.file), file: at.file, line: annotation.line, ...(op ? { op } : {}) }), {})
    } else {
      const sql = this.use({ id: `sql?:${id}`, kind: 'sql', label: `${cls.name}.${name}`, note: 'sqlNotFound', ...at, uncertain: true })
      this.connect(v, sql, { uncertain: true, note: 'sqlNotFound' })
    }
    return v
  }

  private repositoryMethod(id: string, cls: ClassInfo, name: string, decl?: MethodInfo): Vertex {
    const has = (n: string): boolean => decl?.annotations.some((a) => a.name === n) ?? false
    const op = has('Modifying') || WRITE_NAME.test(name) ? 'write' : 'read'
    const note = !decl ? 'inheritedMethod' : has('Query') ? 'query' : 'derivedQuery'
    const v = this.use({ id: `m:${id}`, kind: 'repository', label: `${cls.name}.${name}`, note, file: decl?.owner.file ?? cls.file, line: decl?.line ?? cls.line, op })
    const entity = this.program.repositoryEntity(cls)
    if (entity?.cls) this.connect(v, this.use(this.classNode(entity.cls, 'entity')), { op })
    else {
      const missing = this.use({ id: `ent?:${cls.id}`, kind: 'entity', label: entity?.base ?? '?', note: 'entityNotFound', file: cls.file, line: cls.line, uncertain: true })
      this.connect(v, missing, { uncertain: true, note: 'entityNotFound' })
    }
    return v
  }

  // --- specifications --------------------------------------------------------------------------------------

  private classNode(cls: ClassInfo, kind: 'entity' | 'dto'): NodeData {
    const node = { id: `${kind}:${cls.id}`, kind, label: cls.name, file: cls.file, line: cls.line }
    if (kind === 'dto') return { ...node, sub: cls.unit.pkg }
    const table = cls.annotations.find((a) => a.name === 'Table')
    const name = (table?.args.name ?? table?.args.value)?.[0]
    return { ...node, note: 'entity', ...(name ? { sub: stringValue(this.program.withConstants(name, cls)).text } : {}) }
  }

  /** Entities and DTOs named in a type, looking through collections and wrappers. */
  private specs(t: RType): NodeData[] {
    const out: NodeData[] = []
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

  requestSpecs(m: MethodInfo): Vertex[] {
    return m.params
      .filter((p) => !p.annotations.some((a) => NOT_A_SPEC.has(a)))
      .flatMap((p) => this.specs(this.program.resolveType(p.type, m.owner, m)))
      .map((n) => this.use(n))
  }
  responseSpecs(m: MethodInfo): Vertex[] {
    return m.ret ? this.specs(this.program.resolveType(m.ret, m.owner, m)).map((n) => this.use(n)) : []
  }

  /** Types passed through a method: shown with the node, not as nodes of their own. */
  types(v: Vertex): TypeRef[] {
    const { method: m } = v
    if (!m) return []
    let types = this.typeCache.get(v)
    if (!types) {
      const nodes = [...m.params.map((p) => p.type), m.ret].filter(Boolean).flatMap((t) => this.specs(this.program.resolveType(t, m.owner, m)))
      types = [...new Map(nodes.map((n) => [n.id, { id: n.id, kind: n.kind, label: n.label, file: n.file, line: n.line }])).values()]
      this.typeCache.set(v, types)
    }
    return types
  }
}
