import { CallGraph, type AppliedLink } from '../call-graph'
import type { Entrance, EntryPoint } from '../code'
import type { SqlTable } from '../sql-tables'
import { readableSql } from '../sql-text'
import type { Note, SqlText, TypeRef, UnusedStatement } from '../types'
import type { EdgeData, NodeData, Vertex, Vertices } from '../vertices'
import { Cascades, repositoryChange, type Change } from './cascades'
import type { Handler } from './endpoints'
import { mapperText } from './extract-mapper'
import { isPlusType, isWrapper, plusOperation, redeclaredOperation } from './mybatis-plus'
import { Onward } from './onward'
import { clientRequest, targetText } from './outgoing'
import { selfType, SQL_ANNOTATIONS, SUPERTYPES_OF_ANYTHING, type ClassInfo, type MethodInfo, type Program, type RType, type Statement } from './program'
import { accepts, Resolver, WRITE_NAME, type ResolvedCall, type Terminal } from './resolver'
import { Tables } from './tables'
import { Versions } from './versions'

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
const UTILITY = /Utils?$/
/** What such a class does with the values that it is given, and nothing else. */
const ON_VALUES = /^(?:is|has|equals|contains|starts|ends|to|from|as|format|parse|join|split|trim|compare|default|nonNull|copy|convert|encode|decode|valueOf$|of$)/
/** The one method of interfaces of the JDK that classes of any kind have. */
const ONLY_METHOD: Record<string, string> = { AutoCloseable: 'close', Closeable: 'close', Cloneable: '', Comparable: 'compareTo', Runnable: 'run', Callable: 'call' }
const WORKER = /(?:Service|Client|Repository|Mapper|Dao|DAO|Manager|Facade|Gateway|Provider|Handler|Helper|Utils?|Api|Proxy|Adapter|Factory|Processor|Executor|Template)(?:Impl)?$/

/** EntityManager methods that change an entity. */
const ENTITY_CHANGES: Record<string, Change> = { persist: 'persist', merge: 'merge', remove: 'remove' }

type DataAccess = Exclude<Terminal, { kind: 'missing' | 'external' | 'client' }>
const isData = (t: Terminal): t is DataAccess => t.kind !== 'missing' && t.kind !== 'external' && t.kind !== 'client'

const using = (uses: SqlTable[] | undefined): { uses?: SqlTable[] } => (uses ? { uses } : {})
const fileName = (path: string): string => path.slice(path.lastIndexOf('/') + 1)

function sqlAt(sql: string | undefined, { file, line }: { file: string; line: number }, isJpql = false): SqlText[] {
  const text = readableSql(sql ?? '')
  return text ? [{ ...(isJpql ? { jpql: true } : {}), text, file, line }] : []
}

/** The calls of a Java project on the map: Spring's beans, MyBatis, Spring Data and what else leads out of the code. */
export class JavaCalls extends CallGraph<MethodInfo, ResolvedCall> {
  protected readonly calls: Map<MethodInfo, ResolvedCall[]>
  private readonly byMethod = new Map<MethodInfo, Vertex>()
  private readonly resolver: Resolver
  private readonly versions: Versions
  private readonly onward: Onward
  /** Classes without source that only hold data, such as those generated from a schema, by full name. */
  private readonly dataTypes: Set<string>
  private readonly tables: Tables
  private readonly cascades: Cascades

  constructor(
    private readonly program: Program,
    map: Vertices,
    links: Map<string, AppliedLink[]>,
    starts: Handler[],
  ) {
    super(map, links)
    this.resolver = new Resolver(program)
    this.tables = new Tables(program)
    this.cascades = new Cascades(program, this.tables)
    this.versions = new Versions(program, this.resolver, starts)
    this.calls = this.versions.calls
    this.resolver.queries.settle(this.calls, this.tables)
    this.onward = new Onward(program, starts, (m, on) => this.versions.of(m, on))
    this.dataTypes = this.computeDataTypes()
    this.build()
    for (const cls of program.classes) {
      const table = program.role(cls) === 'entity' ? this.tables.ofEntity(cls) : null
      if (table) map.declareTable(table.name, table.at)
    }
  }

  enter(id: string, entry?: EntryPoint): Entrance | undefined {
    const m = this.function(id)
    if (!m) return undefined
    const specs = (nodes: NodeData[]): Vertex[] => nodes.map((n) => this.map.use(n))
    const vertex = this.vertex(this.versions.of(m, entry && this.program.classById.get(entry.controller.id)))
    return { vertex, requests: specs(this.requestSpecs(m)), responses: specs(m.ret ? this.specsOf(m.ret, m) : []) }
  }

  // --- facts about methods -----------------------------------------------------------------------------

  protected function(id: string): MethodInfo | undefined {
    return this.program.methodById.get(id)
  }

  protected isDataAccess(m: MethodInfo): boolean {
    const role = this.program.role(m.owner)
    return role === 'mapper' || role === 'repository'
  }

  protected dataName({ terminal: t, name }: ResolvedCall): string | undefined {
    if (!t || !isData(t)) return undefined
    return t.kind === 'jdbc' ? `${t.api}.${t.run ?? name}` : `${t.cls.name}.${name}`
  }

  /** Reading an attribute of an annotation calls nothing. */
  protected override runs(target: MethodInfo): boolean {
    return target.owner.kind !== 'annotation'
  }

  protected override hasNoImplementation({ noImpl }: ResolvedCall): boolean {
    return !!noImpl && !this.resolver.isInPlace(noImpl)
  }

  protected describe({ owner, annotations }: MethodInfo): { annotations: string[]; supers: string[] } {
    return { annotations: [...owner.annotations, ...annotations].map((a) => `@${a.name}`), supers: [...(owner.superclass ? [owner.superclass] : []), ...owner.interfaces] }
  }

  /** The methods of data access are for others to call: what is left over is not an entry point. */
  protected needsNoCaller(m: MethodInfo): boolean {
    return this.isDataAccess(m) || isWrapper(this.program.libraryTypes(selfType(m.owner))) || this.isReplaced(m)
  }

  /** A default method of which every implementation has its own version. */
  private isReplaced(m: MethodInfo): boolean {
    if (m.owner.kind !== 'interface') return false
    const classes = this.program.implementersOf(m.owner).filter((c) => !c.abstract)
    const same = (x: MethodInfo): boolean => x !== m && x.name === m.name && x.hasBody && x.params.length === m.params.length
    return classes.length > 0 && classes.every((c) => this.program.lineage(selfType(c)).some((t) => t.cls !== m.owner && t.cls?.methods.some(same)))
  }

  unusedStatements(): UnusedStatement[] {
    const used = new Set<unknown>()
    for (const m of this.functionsWithBody()) {
      for (const { terminal: t, name } of this.calls.get(m) ?? []) if (t?.kind === 'mapper') used.add(this.statement(t.cls, name, t.decl))
      for (const to of this.linkedStatements(m)) used.add(this.statement(to.owner, to.name, to))
    }
    return [...this.program.statements.values()]
      .filter((s) => !used.has(s))
      .map((s) => ({ statement: `${s.namespace.slice(s.namespace.lastIndexOf('.') + 1)}.${s.id}`, file: s.file, line: s.line }))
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
        for (const type of cls.fields.values()) {
          const { fqn } = this.program.resolveType(type, cls)
          if (fqn) held.add(fqn)
        }
      }
    }
    const isData = (fqn: string, type: string, calls: { name: string; argc: number }[]): boolean => {
      if (type === 'Builder' || type.endsWith('.Builder')) return true
      const built = calls.some((c) => BUILDS.test(c.name))
      return (
        (!WORKER.test(type) || (UTILITY.test(type) && !held.has(fqn) && calls.every((c) => ON_VALUES.test(c.name)))) &&
        // Nothing but a bean or what is called like one leads anywhere.
        (!held.has(fqn) || built) &&
        // A method reference has -1 arguments.
        (!held.has(fqn) || calls.every(({ name, argc }) => (argc < 1 && ACCESSOR.test(name)) || (argc < 2 && CHANGE.test(name)) || (built && (BUILDS.test(name) || (argc < 2 && OF_BUILT.test(name))))))
      )
    }
    return new Set([...used].filter(([fqn, { type, calls }]) => isData(fqn, type, calls)).map(([fqn]) => fqn))
  }

  // --- building ------------------------------------------------------------------------------------------

  protected vertex(m: MethodInfo): Vertex {
    const known = this.byMethod.get(m)
    if (known) return known
    // Someone has recorded a call of it.
    if (!m.hasBody && this.program.role(m.owner) === 'external') return this.client(m.owner, m)
    const tx = this.program.transaction(m)
    const kind = this.program.role(m.owner)
    const node: NodeData = { id: `m:${m.id}`, kind, label: `${m.owner.name}.${m.name === '<init>' ? 'new' : m.name}`, sub: m.owner.unit.pkg, file: m.file, line: m.line, ...(tx === undefined ? {} : { tx }) }
    const data = {
      method: m,
      leadsToData: this.leadsToData(m),
      // A default method of a mapper that touches no data is a helper as well.
      isPlain: kind === 'class' || kind === 'entity' || ((kind === 'mapper' || kind === 'repository') && m.hasBody),
      typesOf: () => this.typesOf(m),
    }
    const v = m.self ? this.map.addVersion(node, data) : this.map.use(node, data)
    this.byMethod.set(m, v)
    return v
  }

  protected possibleTargets(c: ResolvedCall, m: MethodInfo, index: number): MethodInfo[] {
    if (!c.unknownReceiver) return []
    const argc = m.calls[index]?.argc ?? -1
    // Nobody but Spring has a controller in hand.
    return (this.program.methodsByName.get(c.name) ?? []).filter((x) => accepts(x, argc) && (c.fromLibrary ? this.isKnownToLibraries(x) : this.program.role(x.owner) !== 'controller'))
  }

  /** A library can only hand out the project's own object under a type of the library that its class has. */
  private isKnownToLibraries({ owner, name }: MethodInfo): boolean {
    return this.program.libraryTypes(selfType(owner)).some((t) => !SUPERTYPES_OF_ANYTHING.has(t.base) && !isPlusType(t) && (ONLY_METHOD[t.base] ?? name) === name)
  }

  protected attach(from: Vertex, m: MethodInfo, { terminal: t, name }: ResolvedCall, edge: EdgeData, next: () => number): void {
    if (!t || (t.kind === 'missing' && this.dataTypes.has(t.fqn))) return
    this.attachTerminal(from, m, t, name, edge, t.kind === 'jdbc' || t.kind === 'external' ? next() : 0)
  }

  protected attachTarget(from: Vertex, m: MethodInfo, to: MethodInfo, edge: EdgeData): void {
    this.attachTerminal(from, m, { kind: this.program.role(to.owner) === 'mapper' ? 'mapper' : 'repository', cls: to.owner, decl: to }, to.name, edge, 0)
  }

  private attachTerminal(from: Vertex, m: MethodInfo, t: Terminal, name: string, edge: EdgeData, nth: number): void {
    const here = { file: m.file, line: edge.line ?? m.line }
    if (t.kind === 'missing') {
      const to = this.map.use({ id: `missing:${m.id}>${t.fqn}#${name}`, kind: 'unknown', label: `${t.type}.${name}`, sub: t.fqn, note: 'missingSource', ...here, uncertain: true })
      this.map.connect(from, to, { ...edge, uncertain: true, note: 'missingSource' })
      return
    }
    if (t.kind === 'jdbc') {
      const table = t.entity && this.tables.ofEntity(t.entity)
      const change = t.api === 'EntityManager' ? ENTITY_CHANGES[name] : undefined
      const uses = table && t.entity ? [{ name: table.name, op: t.op === 'write' ? ('write' as const) : ('read' as const) }, ...(change ? this.cascades.along(t.entity, change) : [])] : t.sql ? this.tables.ofCall(name, t.sql, m.owner) : t.uses
      const op = table || !uses ? t.op : uses.some((u) => u.op === 'write') ? 'write' : 'read'
      this.map.connect(from, this.map.use({ id: `jdbc:${m.id}:${nth}${m.self ? `@${m.self.id}` : ''}`, kind: 'sql', label: `${t.api}.${t.run ?? name}`, note: t.builtIn ? 'inheritedMethod' : t.query ? 'querydsl' : 'jdbc', ...here, op }, { ...using(uses), ...(t.sql ? { sqlOf: () => sqlAt(this.program.sqlText(t.sql ?? '', m.owner), here, name === 'createQuery') } : {}) }), edge)
      return
    }
    if (t.kind === 'plus') {
      this.map.connect(from, this.plusMethod(t.cls, name, t.entity, t.op), edge)
      return
    }
    if (t.kind === 'external') {
      const target = t.to ? targetText(this.program, t.to, m.owner) : ''
      const sub = [t.http, target].filter(Boolean).join(' ')
      const to = this.map.use({ id: `ext:${m.id}:${nth}${m.self ? `@${m.self.id}` : ''}`, kind: 'external', label: `${t.api}.${name}`, note: t.way, ...(sub ? { sub } : {}), ...here })
      this.map.connect(from, to, edge)
      for (const { method, note } of this.onward.of(t, m.owner)) this.map.connect(to, this.vertex(method), { note })
      return
    }
    if (t.kind === 'client') return this.map.connect(from, this.client(t.cls, t.decl), edge)
    const { cls, decl } = t
    const id = `${cls.id}#${name}${decl ? decl.id.slice(decl.id.indexOf('(')) : '(?)'}`
    const known = this.map.find(`m:${id}`)
    if (known) this.map.connect(from, known, edge)
    else this.map.connect(from, t.kind === 'mapper' ? this.mapperMethod(id, cls, name, decl, t.op) : this.repositoryMethod(id, cls, name, decl, t.op), edge)
  }

  /** A method that calls another service, under the name of the interface that says which one. */
  private client(cls: ClassInfo, decl: MethodInfo): Vertex {
    const id = `m:${cls.id}${decl.id.slice(decl.id.indexOf('#'))}`
    const known = this.map.find(id)
    if (known) return known
    const v = this.map.use({ id, kind: 'external', label: `${cls.name}.${decl.name}`, note: 'httpCall', sub: clientRequest(this.program, cls, decl), file: decl.file, line: decl.line })
    for (const { method, note } of this.onward.client(cls, decl)) this.map.connect(v, this.vertex(method), { note })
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
    return this.map.find(node.id) ?? this.onEntity(node, cls, entity, op)
  }

  /** A vertex for a method whose SQL follows from the entity it is for. */
  private onEntity(node: NodeData, cls: ClassInfo, entity: RType | null, op: 'read' | 'write', uses?: SqlTable[], change?: Change): Vertex {
    const table = entity?.cls && this.tables.ofEntity(entity.cls)
    const also = change && entity?.cls ? this.cascades.along(entity.cls, change) : []
    const v = this.map.use(node, using(uses ?? (table ? [{ name: table.name, op }, ...also] : undefined)))
    if (entity?.cls) this.map.connect(v, this.map.use(this.classNode(entity.cls, 'entity')), { op })
    else {
      const missing = this.map.use({ id: `ent?:${cls.id}`, kind: 'entity', label: entity?.base ?? '?', note: 'entityNotFound', file: cls.file, line: cls.line, uncertain: true })
      this.map.connect(v, missing, { uncertain: true, note: 'entityNotFound' })
    }
    return v
  }

  private mapperMethod(id: string, cls: ClassInfo, name: string, decl?: MethodInfo, through?: 'read' | 'write'): Vertex {
    const at = { file: decl?.file ?? cls.file, line: decl?.line ?? cls.line }
    const annotation = decl?.annotations.find((a) => SQL_ANNOTATIONS[a.name])
    const plus = !annotation && !this.statement(cls, name, decl) && this.program.plus(selfType(cls))
    if (plus) {
      const op = through ?? (decl ? redeclaredOperation(name) : plusOperation(plus.kind, name))
      if (op) return this.onEntity({ id: `m:${id}`, kind: 'mapper', label: `${cls.name}.${name}`, note: through ? 'inheritedDefault' : 'builtInMethod', ...at, op }, cls, plus.entity, op)
    }
    const v = this.map.use({ id: `m:${id}`, kind: 'mapper', label: `${cls.name}.${name}`, sub: cls.unit.pkg, ...at })
    const xml = this.statement(cls, name, decl)
    if (xml) {
      const op = xml.tag === 'select' ? 'read' : 'write'
      this.map.connect(v, this.map.use({ id: `sql:${xml.namespace}#${xml.id}`, kind: 'sql', label: `<${xml.tag} id="${xml.id}">`, sub: fileName(xml.file), file: xml.file, line: xml.line, op }, { ...using(this.tables.ofStatement(xml)), sqlOf: (read) => this.mapperSql(xml, read) }), {})
    } else if (annotation) {
      const op = SQL_ANNOTATIONS[annotation.name]
      this.map.connect(v, this.map.use({ id: `sql:${id}@`, kind: 'sql', label: `@${annotation.name}`, sub: fileName(at.file), file: at.file, line: annotation.line, ...(op ? { op } : {}) }, { ...using(this.tables.ofAnnotation(annotation, decl?.owner ?? cls)), sqlOf: () => sqlAt(this.tables.textOf(annotation, decl?.owner ?? cls), { file: at.file, line: annotation.line }) }), {})
    } else {
      const sql = this.map.use({ id: `sql?:${id}`, kind: 'sql', label: `${cls.name}.${name}`, note: 'sqlNotFound', ...at, uncertain: true })
      this.map.connect(v, sql, { uncertain: true, note: 'sqlNotFound' })
    }
    return v
  }

  private repositoryMethod(id: string, cls: ClassInfo, name: string, decl?: MethodInfo, through?: 'read' | 'write'): Vertex {
    const has = (n: string): boolean => decl?.annotations.some((a) => a.name === n) ?? false
    const op: 'read' | 'write' = through ?? (has('Modifying') || WRITE_NAME.test(name) ? 'write' : 'read')
    const note: Note = through ? 'inheritedDefault' : !decl ? 'inheritedMethod' : has('Query') ? 'query' : 'derivedQuery'
    const entity = this.program.repositoryEntity(cls)
    const node: NodeData = { id: `m:${id}`, kind: 'repository', label: `${cls.name}.${name}`, note, file: decl?.file ?? cls.file, line: decl?.line ?? cls.line, op }
    const change = has('Query') || has('NativeQuery') || through ? undefined : repositoryChange(name)
    const v = this.onEntity(node, cls, entity, op, this.tables.ofQuery(decl, entity?.cls), change)
    if (note === 'query') {
      v.sqlOf = () => {
        const query = this.tables.queryText(decl)
        return query ? sqlAt(query.text, { file: node.file, line: query.line }, !query.isNative) : []
      }
    }
    return v
  }

  /** A statement of a mapper file and the parts that it includes, in the order in which they are met. */
  private mapperSql({ namespace, id }: Statement, read: (file: string) => string): SqlText[] {
    const { mapperElements } = this.program
    const seen = new Set([`statement:${namespace}.${id}`])
    const out: SqlText[] = []
    for (const key of seen) {
      const e = mapperElements.get(key)
      const text = e && mapperText(read(e.file), key)
      if (!e || text === undefined) continue
      out.push({ ...(out.length ? { name: `<sql id="${e.id}">` } : {}), text, file: e.file, line: e.line })
      for (const used of e.uses) if (used.startsWith('sql:')) seen.add(used)
    }
    return out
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

  private specsOf(type: string, m: MethodInfo): NodeData[] {
    return this.specs(this.program.resolveType(type, m.owner, m))
  }

  private requestSpecs(m: MethodInfo): NodeData[] {
    return m.params.filter((p) => !p.annotations.some((a) => NOT_A_SPEC.has(a))).flatMap((p) => this.specsOf(p.type, m))
  }

  private typesOf(m: MethodInfo): TypeRef[] {
    const nodes = [...m.params.map((p) => p.type), m.ret].filter(Boolean).flatMap((t) => this.specsOf(t, m))
    return [...new Map(nodes.map((n) => [n.id, { id: n.id, kind: n.kind, label: n.label, file: n.file, line: n.line }])).values()]
  }
}
