import { selfType, SQL_ANNOTATIONS, SUPERTYPES_OF_ANYTHING, type ClassInfo, type MethodInfo, type Program, type RType } from './java/program'
import type { Handler } from './java/endpoints'
import { Onward } from './java/onward'
import type { LinkRecord } from './records'
import { Cascades, repositoryChange, type Change } from './java/cascades'
import { isPlusType, plusOperation, redeclaredOperation } from './java/mybatis-plus'
import { clientRequest, targetText } from './java/outgoing'
import { accepts, WRITE_NAME, type ResolvedCall, type Resolver, type Terminal } from './java/resolver'
import { isDynamic, type SqlTable } from './sql-tables'
import { tableKeys, Tables } from './java/tables'
import type { FlowEdge, FlowNode, Note, TableRef, TypeRef } from './types'
import { Versions } from './java/versions'

const WRAPPERS = new Set([
  'ResponseEntity', 'List', 'Set', 'Collection', 'Page', 'Slice', 'Optional', 'Mono', 'Flux', 'CompletableFuture', 'Iterable', 'HttpEntity', 'Callable', 'DeferredResult',
])
/** Parameters bound from something other than the request body or form. */
const NOT_A_SPEC = new Set(['AuthenticationPrincipal', 'PathVariable', 'RequestHeader', 'CookieValue'])

/** What is called on an object that only holds data. */
const ACCESSOR = /^(?!getInstance$|getBean$)(?:(?:get|is|has)[A-Z]\w*|values|name|ordinal|hashCode|toString)$/
const CHANGE = /^(?:set[A-Z]\w*|equals)$/
/** Shows that a class is built from its parts or written out as bytes, as those generated from a schema are. */
const BUILDS = /^(?:builder|newBuilder|toBuilder|parseFrom|toByteArray|toByteString)$/
const OF_BUILT = /^(?:get[A-Z]\w*|contains[A-Z]\w*|valueOf|forNumber|getDefaultInstance)$/
const DATA_HOLDERS = new Set(['class', 'entity'])
const WORKER = /(?:Service|Client|Repository|Mapper|Dao|DAO|Manager|Facade|Gateway|Provider|Handler|Helper|Utils?|Api|Proxy|Adapter|Factory|Processor|Executor|Template)(?:Impl)?$/

/** EntityManager methods that change an entity. */
const ENTITY_CHANGES: Record<string, Change> = { persist: 'persist', merge: 'merge', remove: 'remove' }

type DataAccess = Exclude<Terminal, { kind: 'missing' | 'external' | 'client' }>
const isData = (t: Terminal): t is DataAccess => t.kind !== 'missing' && t.kind !== 'external' && t.kind !== 'client'

export type NodeData = Omit<FlowNode, 'depth'>
export type EdgeData = Omit<FlowEdge, 'from' | 'to'>
export interface Arc {
  to: number
  edge: EdgeData
}
export interface Vertex {
  index: number
  /** The versions of a method have the same ID: to the outside they are one node. */
  node: NodeData
  out: Arc[]
  method?: MethodInfo
  /** Tables read or written here. */
  uses?: SqlTable[]
}
export interface TableUsers {
  id: string
  name: string
  /** The entity, or else the first statement that uses the table. */
  at: { file: string; line: number }
  users: { vertex: Vertex; op: 'read' | 'write'; along?: true | undefined }[]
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
  private readonly byMethod = new Map<MethodInfo, Vertex>()
  private readonly versionsOf = new Map<string, Vertex[]>()
  private readonly versions: Versions
  private readonly onward: Onward
  private readonly calls: Map<MethodInfo, ResolvedCall[]>
  private readonly reachesData: Set<MethodInfo>
  /** Classes without source that only hold data, such as those generated from a schema, by full name. */
  private readonly dataTypes: Set<string>
  /** The classes that records leave for the bean in the fields of an interface: none when they do not agree. */
  private readonly answers = new Map<string, { classes: ClassInfo[]; edge: EdgeData }>()
  private useful: Uint8Array = new Uint8Array(0)
  private readonly typeCache = new Map<Vertex, TypeRef[]>()
  private readonly tables: Tables
  private readonly cascades: Cascades
  /** Every table that is read or written, by node ID. */
  readonly tableUsers = new Map<string, TableUsers>()
  private readonly tableKey: (name: string) => string

  constructor(
    private readonly program: Program,
    private readonly resolver: Resolver,
    private readonly links: Map<string, AppliedLink[]>,
    starts: Handler[],
  ) {
    this.tables = new Tables(program)
    this.cascades = new Cascades(program, this.tables)
    this.versions = new Versions(program, resolver, starts)
    this.calls = this.versions.calls
    this.onward = new Onward(program, starts, (m, on) => this.versions.of(m, on))
    this.reachesData = this.computeReachesData()
    this.dataTypes = this.computeDataTypes()
    this.collectAnswers()
    for (const m of this.calls.keys()) this.expand(m)
    this.useful = this.computeUseful()
    this.tableKey = tableKeys(this.all.flatMap((v) => (v.uses ?? []).map((u) => u.name)))
    this.collectTables()
  }

  private collectTables(): void {
    for (const vertex of this.all) {
      for (const { name, op, along, at } of vertex.uses ?? []) {
        const id = this.tableId(name, vertex)
        const known = this.tableUsers.get(id)
        if (known) known.users.push({ vertex, op, along })
        else this.tableUsers.set(id, { id, name, at: at ?? { file: vertex.node.file, line: vertex.node.line }, users: [{ vertex, op, along }] })
      }
    }
    for (const cls of this.program.classes) {
      const table = this.program.role(cls) === 'entity' ? this.tables.ofEntity(cls) : null
      const known = table && this.tableUsers.get(this.tableId(table.name))
      if (known) known.at = table.at
    }
  }

  /** A name that is not known at all says nothing about another one like it, so each place has its own. */
  private tableId(name: string, at?: Vertex): string {
    return `table:${this.tableKey(name)}${at && /^\$\{[^}]*\}$/.test(name) ? `@${at.node.id}` : ''}`
  }

  /** Tables to show with a node, under the name that is used for all of its spellings. */
  tablesOf(v: Vertex): TableRef[] | undefined {
    const { uses, node } = v
    if (node.kind === 'entity' && node.sub) {
      const id = this.tableId(node.sub)
      return this.tableUsers.has(id) ? [{ id, name: node.sub }] : undefined
    }
    return uses?.map(({ name, op, along }) => {
      const id = this.tableId(name, v)
      return { id, name: this.tableUsers.get(id)?.name ?? name, op, ...(isDynamic(name) ? { uncertain: true } : {}), ...(along ? { along } : {}) }
    })
  }

  get(id: string): Vertex[] {
    const known = this.byId.get(id)
    return [...(known ? [known] : []), ...(this.versionsOf.get(id) ?? [])]
  }

  /** Where a path starts that calls a method on an object of a class. */
  start(m: MethodInfo, self?: ClassInfo): Vertex {
    return this.method(this.versions.of(m, self))
  }

  /** False for calls into plain classes and entities that lead nowhere (getters, helpers, form objects). */
  isUseful(index: number): boolean {
    return this.useful[index] === 1
  }

  /** By calls alone: what a message or a request to another service leads to is not a reason to ask who calls the method. */
  leadsToData(m: MethodInfo): boolean {
    return this.reachesData.has(m)
  }

  // --- facts about methods -----------------------------------------------------------------------------

  /** Without the versions of methods, which have `self`. */
  methodsWithBody(): MethodInfo[] {
    return [...this.calls.keys()].filter((m) => !m.self)
  }

  /** Methods that others call, whichever version of them. */
  called(): Set<string> {
    const out = new Set<string>()
    for (const m of this.calls.keys()) for (const c of this.callees(m)) if (c.id !== m.id) out.add(c.id)
    return out
  }

  callees(m: MethodInfo): MethodInfo[] {
    return [...(this.calls.get(m) ?? []).flatMap((c) => c.targets), ...(this.links.get(m.id) ?? []).flatMap((l) => this.linkTarget(l).method ?? [])]
  }

  /** Data access that happens directly in a method. */
  terminals(m: MethodInfo): { terminal: DataAccess; name: string }[] {
    const out: { terminal: DataAccess; name: string }[] = []
    for (const c of this.calls.get(m) ?? []) if (c.terminal && isData(c.terminal)) out.push({ terminal: c.terminal, name: c.name })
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
    return (role === 'mapper' || role === 'repository') && !method.hasBody ? { terminal: { kind: role, cls: method.owner, decl: method } } : { method }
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

  /** Judged by the whole project: one call of another kind, or one bean that holds the class in a field, and it may do work. */
  private computeDataTypes(): Set<string> {
    const used = new Map<string, { type: string; calls: { name: string; argc: number }[] }>()
    for (const [m, calls] of this.calls) {
      calls.forEach(({ terminal, name }, i) => {
        if (terminal?.kind !== 'missing') return
        const use = used.get(terminal.fqn) ?? { type: terminal.type, calls: [] }
        use.calls.push({ name, argc: m.calls[i]?.argc ?? 0 })
        used.set(terminal.fqn, use)
      })
    }
    const held = new Set<string>()
    if (used.size) {
      for (const cls of this.program.classes) {
        if (DATA_HOLDERS.has(this.program.role(cls))) continue
        for (const type of Object.values(cls.fields)) {
          const { fqn } = this.program.resolveType(type, cls)
          if (fqn) held.add(fqn)
        }
      }
    }
    const isData = (fqn: string, type: string, calls: { name: string; argc: number }[]): boolean => {
      if (type === 'Builder' || type.endsWith('.Builder')) return true
      const built = calls.some((c) => BUILDS.test(c.name))
      return (
        !WORKER.test(type) &&
        (built || !held.has(fqn)) &&
        // A method reference has -1 arguments.
        calls.every(({ name, argc }) => (argc < 1 && ACCESSOR.test(name)) || (argc < 2 && CHANGE.test(name)) || (built && (BUILDS.test(name) || (argc < 2 && OF_BUILT.test(name)))))
      )
    }
    return new Set([...used].filter(([fqn, { type, calls }]) => isData(fqn, type, calls)).map(([fqn]) => fqn))
  }

  private computeUseful(): Uint8Array {
    const incoming: number[][] = this.all.map(() => [])
    for (const v of this.all) for (const a of v.out) incoming[a.to]?.push(v.index)
    const useful = new Uint8Array(this.all.length)
    // A default method of a mapper that touches no data is one as well.
    const isPlain = ({ node: { kind, op }, method }: Vertex): boolean => kind === 'class' || kind === 'entity' || ((kind === 'mapper' || kind === 'repository') && !op && !!method?.hasBody)
    const isHelper = (v: Vertex): boolean => !!v.method && isPlain(v) && !v.node.uncertain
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

  private use(node: NodeData, method?: MethodInfo, uses?: SqlTable[]): Vertex {
    let v = this.byId.get(node.id)
    if (!v) {
      v = { index: this.all.length, node, out: [], ...(method ? { method } : {}), ...(uses ? { uses } : {}) }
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

  private method(m: MethodInfo): Vertex {
    const id = `m:${m.id}`
    const known = this.byMethod.get(m) ?? (m.self ? undefined : this.byId.get(id))
    if (known) return known
    // Someone has recorded a call of it.
    if (!m.hasBody && this.program.role(m.owner) === 'external') return this.client(m.owner, m)
    const tx = this.program.transaction(m)
    const node: NodeData = { id, kind: this.program.role(m.owner), label: `${m.owner.name}.${m.name === '<init>' ? 'new' : m.name}`, sub: m.owner.unit.pkg, file: m.owner.file, line: m.line, ...(tx === undefined ? {} : { tx }) }
    if (!m.self) return this.use(node, m)
    const v: Vertex = { index: this.all.length, node, out: [], method: m }
    this.all.push(v)
    this.byMethod.set(m, v)
    this.versionsOf.set(id, [...(this.versionsOf.get(id) ?? []), v])
    return v
  }

  /** Someone has recorded what this call means. */
  private isSettled(m: MethodInfo, call: ResolvedCall): boolean {
    return (this.links.get(m.id) ?? []).some((l) => !l.edge.stale && l.edge.line === call.line && (call.event || this.program.methodById.get(l.to)?.name === call.name))
  }

  /** A record about one call on an injected field also tells what the others call. */
  private collectAnswers(): void {
    for (const [from, links] of this.links) {
      const m = this.program.methodById.get(from)
      for (const call of (m && this.calls.get(m)) ?? []) {
        if (!call.choice) continue
        const { key, methods } = call.choice
        for (const l of links) {
          if (l.edge.stale || l.edge.line !== call.line) continue
          // Several classes may inherit the method.
          const classes = [...methods].filter(([, own]) => own.some((x) => x.id === l.to)).map(([c]) => c)
          if (!classes.length) continue
          const known = this.answers.get(key)
          this.answers.set(key, { classes: known ? known.classes.filter((c) => classes.includes(c)) : classes, edge: known?.edge ?? l.edge })
        }
      }
    }
  }

  /** What a call leads to according to a record about another call on the same bean. */
  private answerTo({ choice }: ResolvedCall): { methods: MethodInfo[]; edge: EdgeData } | undefined {
    const answer = choice && this.answers.get(choice.key)
    if (!answer) return undefined
    const methods = [...new Set(answer.classes.flatMap((c) => choice.methods.get(c) ?? []))]
    return new Set(methods.map((x) => x.owner)).size === 1 ? { methods, edge: answer.edge } : undefined
  }

  /** Calls with the same key are on the same bean, whichever it is. */
  choiceAt(m: MethodInfo | undefined, line: number, name: string | undefined): string | undefined {
    return m && this.calls.get(m)?.find((c) => c.line === line && c.name === name && c.choice)?.choice?.key
  }

  private expand(m: MethodInfo): void {
    const from = this.method(m)
    let ends = 0
    this.calls.get(m)?.forEach((call, i) => {
      const doubt = call.doubt ? { uncertain: true, note: call.doubt } : call.any ? { note: 'anyImpl' as const } : {}
      for (const t of call.targets) {
        if (t.id === m.id || t.owner.kind === 'annotation') continue // reading an attribute calls nothing
        const to = this.method(t)
        const remark = call.event ? (call.event.possible.has(t) ? { uncertain: true, note: 'eventSubtype' as const } : { note: 'event' as const }) : doubt
        this.connect(from, to, { line: call.line, ...remark })
        if (call.noImpl && !this.resolver.isInPlace(call.noImpl)) this.flag(to, 'noImpl')
      }
      const answer = this.isSettled(m, call) ? undefined : this.answerTo(call)
      for (const t of answer?.methods ?? []) this.connect(from, this.method(t), { ...answer?.edge, line: call.line })
      if (call.terminal && !(call.terminal.kind === 'missing' && this.dataTypes.has(call.terminal.fqn))) this.attach(from, m, call.terminal, call.name, { line: call.line, ...doubt }, call.terminal.kind === 'jdbc' || call.terminal.kind === 'external' ? ends++ : 0)
      const suspects = this.suspects(call, m, i)
      if (!suspects.length) return
      const id = `unknown:${m.id}:${i}`
      if (this.isSettled(m, call)) return
      const note = call.event ? 'unknownEvent' : 'unknownReceiver'
      const to = this.use({
        id,
        kind: 'unknown',
        label: `?.${call.name}`,
        sub: suspects.slice(0, 3).join(', ') + (suspects.length > 3 ? ', …' : ''),
        note,
        file: m.owner.file,
        line: call.line,
        uncertain: true,
      })
      this.connect(from, to, { uncertain: true, note, line: call.line })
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
   * Project methods that a call on an unknown receiver, or an unknown event, could mean, limited to those that lead to data. Calls
   * that cannot matter to the map (library chains, getters) therefore stay out of the list of gaps.
   */
  private suspects(c: ResolvedCall, m: MethodInfo, index: number): string[] {
    if (c.event) return (c.event.unknown ?? []).filter((x) => this.reachesData.has(x)).map((x) => `${x.owner.name}.${x.name}`)
    if (!c.unknownReceiver) return []
    const argc = m.calls[index]?.argc ?? -1
    const hits = (this.program.methodsByName.get(c.name) ?? []).filter((x) => {
      if (!accepts(x, argc) || (c.fromLibrary && !this.isKnownToLibraries(x.owner))) return false
      const role = this.program.role(x.owner)
      return role === 'mapper' || role === 'repository' || this.reachesData.has(x)
    })
    return [...new Set(hits.map((x) => `${x.owner.name}.${x.name}`))]
  }

  /** A library can only hand out the project's own object under a type of the library that its class has. */
  private isKnownToLibraries(cls: ClassInfo): boolean {
    return this.program.libraryTypes(selfType(cls)).some((t) => !SUPERTYPES_OF_ANYTHING.has(t.base) && !isPlusType(t))
  }

  private attach(from: Vertex, m: MethodInfo, t: Terminal, name: string, edge: EdgeData, nth: number): void {
    const here = { file: m.owner.file, line: edge.line ?? m.line }
    if (t.kind === 'missing') {
      const to = this.use({ id: `missing:${m.id}>${t.fqn}#${name}`, kind: 'unknown', label: `${t.type}.${name}`, sub: t.fqn, note: 'missingSource', ...here, uncertain: true })
      this.connect(from, to, { ...edge, uncertain: true, note: 'missingSource' })
      return
    }
    if (t.kind === 'jdbc') {
      const table = t.entity && this.tables.ofEntity(t.entity)
      const change = t.api === 'EntityManager' ? ENTITY_CHANGES[name] : undefined
      const uses = table && t.entity ? [{ name: table.name, op: t.op === 'write' ? ('write' as const) : ('read' as const) }, ...(change ? this.cascades.along(t.entity, change) : [])] : t.sql ? this.tables.ofCall(name, t.sql, m.owner) : undefined
      const op = table || !uses ? t.op : uses.some((u) => u.op === 'write') ? 'write' : 'read'
      this.connect(from, this.use({ id: `jdbc:${m.id}:${nth}${m.self ? `@${m.self.id}` : ''}`, kind: 'sql', label: `${t.api}.${name}`, note: t.builtIn ? 'inheritedMethod' : 'jdbc', ...here, op }, undefined, uses), edge)
      return
    }
    if (t.kind === 'plus') {
      this.connect(from, this.plusMethod(t.cls, name, t.entity, t.op), edge)
      return
    }
    if (t.kind === 'external') {
      const target = t.to ? targetText(this.program, t.to, m.owner) : ''
      const sub = [t.http, target].filter(Boolean).join(' ')
      const to = this.use({ id: `ext:${m.id}:${nth}${m.self ? `@${m.self.id}` : ''}`, kind: 'external', label: `${t.api}.${name}`, note: t.way, ...(sub ? { sub } : {}), ...here })
      this.connect(from, to, edge)
      for (const { method, note } of this.onward.of(t, m.owner)) this.connect(to, this.method(method), { note })
      return
    }
    if (t.kind === 'client') return this.connect(from, this.client(t.cls, t.decl), edge)
    const { cls, decl } = t
    const id = `${cls.id}#${name}${decl ? decl.id.slice(decl.id.indexOf('(')) : '(?)'}`
    const known = this.byId.get(`m:${id}`)
    if (known) this.connect(from, known, edge)
    else this.connect(from, t.kind === 'mapper' ? this.mapperMethod(id, cls, name, decl, t.op) : this.repositoryMethod(id, cls, name, decl, t.op), edge)
  }

  /** A method that calls another service, under the name of the interface that says which one. */
  private client(cls: ClassInfo, decl: MethodInfo): Vertex {
    const id = `m:${cls.id}${decl.id.slice(decl.id.indexOf('#'))}`
    const known = this.byId.get(id)
    if (known) return known
    const v = this.use({ id, kind: 'external', label: `${cls.name}.${decl.name}`, note: 'httpCall', sub: clientRequest(this.program, cls, decl), file: decl.owner.file, line: decl.line })
    for (const { method, note } of this.onward.client(cls, decl)) this.connect(v, this.method(method), { note })
    return v
  }

  /** The XML statement or the annotation that holds the SQL of a mapper method. */
  statement(cls: ClassInfo, name: string, decl?: MethodInfo) {
    const { statements } = this.program
    return statements.get(`${cls.fqn}#${name}`) ?? (decl && statements.get(`${decl.owner.fqn}#${name}`))
  }

  /** A method that is not in the source: it works on the table of one entity. */
  private plusMethod(cls: ClassInfo, name: string, entity: RType | null, op: 'read' | 'write'): Vertex {
    const isEntity = this.program.role(cls) === 'entity'
    const node = { id: `plus:${cls.id}#${name}`, kind: isEntity ? ('sql' as const) : ('service' as const), label: `${cls.name}.${name}`, note: 'builtInMethod' as const, file: cls.file, line: cls.line, op }
    return this.byId.get(node.id) ?? this.onEntity(node, cls, entity, op)
  }

  /** A vertex for a method whose SQL follows from the entity it is for. */
  private onEntity(node: NodeData, cls: ClassInfo, entity: RType | null, op: 'read' | 'write', uses?: SqlTable[], change?: Change): Vertex {
    const table = entity?.cls && this.tables.ofEntity(entity.cls)
    const also = change && entity?.cls ? this.cascades.along(entity.cls, change) : []
    const v = this.use(node, undefined, uses ?? (table ? [{ name: table.name, op }, ...also] : undefined))
    if (entity?.cls) this.connect(v, this.use(this.classNode(entity.cls, 'entity')), { op })
    else {
      const missing = this.use({ id: `ent?:${cls.id}`, kind: 'entity', label: entity?.base ?? '?', note: 'entityNotFound', file: cls.file, line: cls.line, uncertain: true })
      this.connect(v, missing, { uncertain: true, note: 'entityNotFound' })
    }
    return v
  }

  private mapperMethod(id: string, cls: ClassInfo, name: string, decl?: MethodInfo, through?: 'read' | 'write'): Vertex {
    const at = { file: decl?.owner.file ?? cls.file, line: decl?.line ?? cls.line }
    const annotation = decl?.annotations.find((a) => SQL_ANNOTATIONS[a.name])
    const plus = !annotation && !this.statement(cls, name, decl) && this.program.plus(selfType(cls))
    if (plus) {
      const op = through ?? (decl ? redeclaredOperation(name) : plusOperation(plus.kind, name))
      if (op) return this.onEntity({ id: `m:${id}`, kind: 'mapper', label: `${cls.name}.${name}`, note: through ? 'inheritedDefault' : 'builtInMethod', ...at, op }, cls, plus.entity, op)
    }
    const v = this.use({ id: `m:${id}`, kind: 'mapper', label: `${cls.name}.${name}`, sub: cls.unit.pkg, ...at })
    const xml = this.statement(cls, name, decl)
    if (xml) {
      const op = xml.tag === 'select' ? 'read' : 'write'
      this.connect(v, this.use({ id: `sql:${xml.namespace}#${xml.id}`, kind: 'sql', label: `<${xml.tag} id="${xml.id}">`, sub: fileName(xml.file), file: xml.file, line: xml.line, op }, undefined, this.tables.ofStatement(xml)), {})
    } else if (annotation) {
      const op = SQL_ANNOTATIONS[annotation.name]
      this.connect(v, this.use({ id: `sql:${id}@`, kind: 'sql', label: `@${annotation.name}`, sub: fileName(at.file), file: at.file, line: annotation.line, ...(op ? { op } : {}) }, undefined, this.tables.ofAnnotation(annotation, decl?.owner ?? cls)), {})
    } else {
      const sql = this.use({ id: `sql?:${id}`, kind: 'sql', label: `${cls.name}.${name}`, note: 'sqlNotFound', ...at, uncertain: true })
      this.connect(v, sql, { uncertain: true, note: 'sqlNotFound' })
    }
    return v
  }

  private repositoryMethod(id: string, cls: ClassInfo, name: string, decl?: MethodInfo, through?: 'read' | 'write'): Vertex {
    const has = (n: string): boolean => decl?.annotations.some((a) => a.name === n) ?? false
    const op: 'read' | 'write' = through ?? (has('Modifying') || WRITE_NAME.test(name) ? 'write' : 'read')
    const note: Note = through ? 'inheritedDefault' : !decl ? 'inheritedMethod' : has('Query') ? 'query' : 'derivedQuery'
    const entity = this.program.repositoryEntity(cls)
    const node: NodeData = { id: `m:${id}`, kind: 'repository', label: `${cls.name}.${name}`, note, file: decl?.owner.file ?? cls.file, line: decl?.line ?? cls.line, op }
    const change = has('Query') || has('NativeQuery') || through ? undefined : repositoryChange(name)
    return this.onEntity(node, cls, entity, op, this.tables.ofQuery(decl, entity?.cls), change)
  }

  // --- specifications --------------------------------------------------------------------------------------

  private classNode(cls: ClassInfo, kind: 'entity' | 'dto'): NodeData {
    const node = { id: `${kind}:${cls.id}`, kind, label: cls.name, file: cls.file, line: cls.line }
    if (kind === 'dto') return { ...node, sub: cls.unit.pkg }
    const table = this.tables.ofEntity(cls)
    return { ...node, note: table?.assumed ? 'assumedTable' : 'entity', ...(table ? { sub: table.name } : {}) }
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
