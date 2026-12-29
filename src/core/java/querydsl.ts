// Queries that are put together with QueryDSL: queryFactory.selectFrom(order).join(order.customer, customer).fetch().
// The Q classes are written when the project is built, so they are known by the class that they are made for.
import { distinctTables, type SqlTable } from '../sql-tables'
import type { CallData, Expr } from './model'
import { libraryType, selfType, type ClassInfo, type MethodInfo, type Program, type RType } from './program'
import type { ResolvedCall, Terminal } from './resolver'
import { entityIn, type Tables } from './tables'

const FACTORY = /^(JPA|JPQL|Hibernate|BlazeJPA)QueryFactory$/
const QUERY = /^(?:JPA|JPQL|Hibernate|BlazeJPA|Fetchable)(?:Query|SubQuery)(?:Base)?$/
const CLAUSE = /^(?:JPA|Hibernate|BlazeJPA)?(?:Update|Delete|Insert)Clause$/
/** The base class of Spring Data for repositories, and what it hands out. */
const SUPPORT = 'QuerydslRepositorySupport'
const PAGER = 'Querydsl'
const EXPRESSIONS = 'JPAExpressions'
/** Classes with static methods that make a part of a query. */
const MAKERS = new Set([EXPRESSIONS, 'Projections', 'Expressions', 'ExpressionUtils', 'GroupBy'])
/** What a table, a column or a condition is written as, besides the Q classes. */
const PARTS = new Set(['EntityPath', 'EntityPathBase', 'PathBuilder', 'BeanPath', 'BooleanBuilder', 'BooleanExpression', 'OrderSpecifier'])
const PATH = '$Path'
const Q_NAME = /^Q[A-Z]/
const SUPPLIED = new Set(['from', 'update', 'delete', 'getQuerydsl', 'getBuilder'])
/** Interfaces of the JDK whose first type arguments are what they are called with. */
const TAKING = /^(?:Function|BiFunction|UnaryOperator|Consumer|BiConsumer|Predicate)$/

const SOURCES = /^(?:from|selectFrom)$/
const JOINS = /^(?:(?:inner|left|right|full|cross)J|j)oin$/
const CHANGES = /^(?:update|delete|insert|insertInto)$/
/** What runs a query, and what it gives for the type that the query selects. */
const ENDS = new Map<string, 'one' | string | null>([
  ['fetch', 'List'], ['fetchOne', 'one'], ['fetchFirst', 'one'], ['fetchCount', null], ['fetchResults', 'QueryResults'], ['stream', 'Stream'], ['iterate', 'Iterator'], ['transform', null], ['createQuery', 'TypedQuery'],
])

const part = (value?: RType): RType => libraryType(PATH, value ? [value] : [])
const isQuery = (t: RType | null | undefined): boolean => !!t && !t.cls && !t.dims && QUERY.test(t.base)
const isClause = (t: RType | null | undefined): boolean => !!t && !t.cls && !t.dims && CLAUSE.test(t.base)

type JdbcTerminal = Extract<Terminal, { kind: 'jdbc' }>

/** What the resolver knows about expressions. */
interface Types {
  typeOf(e: Expr | undefined, m: MethodInfo): RType | null
}

/** A method that is being looked at, and the call that led into it. */
interface Frame {
  m: MethodInfo
  depth: number
  by?: { call: CallData; frame: Frame }
}

/** Found while a query is followed back to where it starts. */
interface Found {
  tables: SqlTable[]
  /** Parameters of the method that runs the query which say what it is about. */
  handed: Set<number>
  /** For each method that is looked at, by the call that led into it. */
  seen: Map<MethodInfo | CallData, Set<unknown>>
  steps: number
}

export class Queries {
  private readonly made = new Map<string, ClassInfo | null>()

  constructor(
    private readonly program: Program,
    private readonly types: Types,
  ) {}

  // --- Q classes and paths -----------------------------------------------------------------------------------

  /** The class that a Q class without source is made for. */
  private subject(t: RType): ClassInfo | null {
    if (t.cls || t.dims || !Q_NAME.test(t.base)) return null
    const key = t.fqn ?? t.base
    let known = this.made.get(key)
    if (known === undefined) this.made.set(key, (known = this.findSubject(t)))
    return known
  }

  private findSubject(t: RType): ClassInfo | null {
    const name = t.base.slice(1).replaceAll('_', '.')
    const beside = t.fqn ? this.program.classesNamed(t.fqn.slice(0, t.fqn.length - t.base.length) + name)[0] : undefined
    if (beside) return beside
    if (t.fqn && !this.program.isMissing(t)) return null
    // The package is not known, or was set to another one.
    const [only, more] = this.program.classesNamed(name).filter((c) => this.program.role(c) === 'entity' || c.annotations.some((a) => a.name === 'Embeddable') || c.methods.some((m) => m.annotations.some((a) => a.name === 'QueryProjection')))
    return more ? null : (only ?? null)
  }

  private pathOf(cls: ClassInfo): RType {
    const { pkg } = cls.unit
    const base = `Q${cls.fqn.slice(pkg ? pkg.length + 1 : 0).replaceAll('.', '_')}`
    return { ...libraryType(base), fqn: pkg ? `${pkg}.${base}` : base }
  }

  /** What a path stands for: Order for QOrder and EntityPath<Order>, the type of the field for order.status. */
  private valueOf(t: RType | null): RType | null {
    if (!t || t.dims) return null
    if (t.cls) return Q_NAME.test(t.base) ? (this.program.libraryTypes(t).find((s) => PARTS.has(s.base))?.args[0] ?? null) : null
    const cls = this.subject(t)
    if (cls) return selfType(cls)
    return t.base === PATH || PARTS.has(t.base) ? (t.args[0] ?? null) : null
  }

  entityOf(t: RType | null): ClassInfo | undefined {
    const value = this.valueOf(t)
    return value?.cls && !value.wildcard && this.program.role(value.cls) === 'entity' ? value.cls : undefined
  }

  /** A path, a condition or another part of a query. */
  isPart(t: RType | null): boolean {
    return !!t && !t.cls && !t.dims && (t.base === PATH || PARTS.has(t.base) || !!this.subject(t))
  }

  /** What a path or a query is for, to match EntityPath<T> with QOrder. */
  inner(t: RType): RType | null {
    return isQuery(t) ? (t.args[0] ?? null) : this.valueOf(t)
  }

  /** `order` of `import static shop.QOrder.order`. */
  imported(name: string, { statics, staticStars }: ClassInfo['unit']): RType | null {
    const named = statics.get(name)
    // The instance that comes with a Q class is called like the class, with a number after what is a word of Java.
    const plain = (holder: string): string => holder.slice(holder.lastIndexOf('.') + 2).toLowerCase()
    const holder = named ?? staticStars.find((s) => Q_NAME.test(s.slice(s.lastIndexOf('.') + 1)) && plain(s) === name.replace(/\d+$/, '').toLowerCase())
    const base = holder?.slice(holder.lastIndexOf('.') + 1)
    if (!holder || !base || !Q_NAME.test(base)) return null
    const [cls] = this.program.classesNamed(holder)
    const t = cls ? selfType(cls) : { ...libraryType(base), fqn: holder }
    return this.valueOf(t) ? t : null
  }

  /** QOrder.order, order.customer; null when that is not a path. */
  field(owner: RType | null, e: Extract<Expr, { k: 'field' }>): RType | null {
    if (!owner || !this.isPart(owner)) return null
    if ((e.obj.k === 'name' || e.obj.k === 'field') && Q_NAME.test(e.obj.name)) return owner
    const value = this.valueOf(owner)
    const type = value?.cls && this.program.fieldType(value.cls, e.name)
    if (!type) return part()
    const cls = entityIn(type)
    return cls && this.program.role(cls) === 'entity' ? this.pathOf(cls) : part(type)
  }

  // --- calls ---------------------------------------------------------------------------------------------------

  /** What a call without an object works on, when it is one of QueryDSL. */
  implied({ name }: CallData, m: MethodInfo): RType | null {
    const { statics, staticStars } = m.owner.unit
    const holder = statics.get(name)
    const base = holder?.slice(holder.lastIndexOf('.') + 1) ?? (name.startsWith('select') && staticStars.some((s) => s.endsWith(`.${EXPRESSIONS}`)) ? EXPRESSIONS : undefined)
    if (base && MAKERS.has(base)) return libraryType(base)
    return SUPPLIED.has(name) && this.isSupported(m.self ?? m.owner) ? libraryType(SUPPORT) : null
  }

  isSupported(cls: ClassInfo): boolean {
    return this.program.libraryTypes(selfType(cls)).some((t) => t.base === SUPPORT)
  }

  private receiver(call: CallData, m: MethodInfo): RType | null {
    if (!call.obj) return this.implied(call, m)
    const on = this.types.typeOf(call.obj, m)
    return on?.cls && SUPPLIED.has(call.name) && this.isSupported(on.cls) ? libraryType(SUPPORT) : on
  }

  /** What a call on something of QueryDSL gives; null for everything else. */
  result(on: RType, call: CallData, m: MethodInfo): Pick<ResolvedCall, 'ret' | 'terminal'> | null {
    if (on.cls || on.dims) return null
    const { name, args } = call
    const [first] = args
    const type = (e: Expr | undefined): RType | null => this.types.typeOf(e, m)
    const valued = (t: RType | null): RType[] => (t && !t.typeVar ? [t] : [])
    const selected = (): RType[] => (args.length > 1 ? [libraryType('Tuple')] : valued(this.valueOf(type(first))))
    const factory = FACTORY.exec(on.base)
    if (factory || on.base === EXPRESSIONS || on.base === SUPPORT) {
      const kind = factory?.[1] === 'JPA' || factory?.[1] === 'Hibernate' ? factory[1] : ''
      if (CHANGES.test(name)) return { ret: libraryType(`${kind}${name === 'update' ? 'Update' : name === 'delete' ? 'Delete' : 'Insert'}Clause`) }
      if (name === 'getQuerydsl') return { ret: libraryType(PAGER) }
      if (name === 'getBuilder') return { ret: libraryType('PathBuilder') }
      return { ret: /^(?:select|from|query$)/.test(name) ? libraryType(`${kind || 'JPQL'}Query`, name === 'query' ? [] : selected()) : null }
    }
    if (isQuery(on)) {
      const gives = ENDS.get(name)
      if (gives === undefined) return { ret: name.startsWith('select') || (name === 'from' && !on.args.length) ? { ...on, args: selected() } : on }
      const [value] = on.args
      return { ret: gives && value ? (gives === 'one' ? value : libraryType(gives, [value])) : null, terminal: { kind: 'jdbc', api: on.base, op: 'read', query: true } }
    }
    if (isClause(on)) return name === 'execute' ? { ret: libraryType('long'), terminal: { kind: 'jdbc', api: on.base, op: 'write', query: true } } : { ret: on }
    if (on.base === PAGER) return { ret: name.startsWith('apply') ? type(args[1]) : name === 'createQuery' ? libraryType('JPQLQuery', selected()) : null }
    if (on.base === 'QueryResults') return { ret: name === 'getResults' && on.args.length ? libraryType('List', on.args) : null }
    if (on.base === 'Projections') {
      const made = type(first)
      return { ret: made?.base === 'Class' ? part(made.args[0]) : part() }
    }
    if (MAKERS.has(on.base)) return { ret: part() }
    return this.isPart(on) ? { ret: name === 'any' || name === 'as' ? on : part() } : null
  }

  /** The type of a parameter of a lambda that is handed to a method of the project: Function<JPAQueryFactory, JPAQuery<T>>. */
  parameter(type: RType, pos: number): RType | null {
    const t = !type.cls && TAKING.test(type.base) ? type.args[pos] : undefined
    return t && !t.cls && (isQuery(t) || FACTORY.test(t.base) || this.isPart(t)) ? t : null
  }

  // --- statements ------------------------------------------------------------------------------------------------

  /**
   * Finds the tables of every query that is run. A method that runs what it is given stands for no statement of its own:
   * each call of it is one.
   */
  settle(calls: Map<MethodInfo, ResolvedCall[]>, tables: Tables): void {
    const walk = new Walk(this, this.program, this.types, calls, tables)
    const runners = new Map<MethodInfo, { params: Set<number>; terminal: JdbcTerminal; name: string; at: number }>()
    const put = (m: MethodInfo, i: number, terminal: Terminal | undefined): void => {
      const list = [...(calls.get(m) ?? [])]
      const { terminal: _, ...call } = list[i] as ResolvedCall
      list[i] = terminal ? { ...call, terminal } : call
      calls.set(m, list)
    }
    const withTables = (t: JdbcTerminal, found: SqlTable[]): JdbcTerminal => (found.length ? { ...t, uses: distinctTables(found) } : t)
    /** True when it was not known before that the method runs what it is given. */
    const note = (m: MethodInfo, i: number, terminal: JdbcTerminal, name: string, { tables: found, handed }: Found): boolean => {
      if (found.length || !handed.size) {
        put(m, i, withTables(terminal, found))
        return false
      }
      const known = runners.get(m)
      put(m, i, undefined)
      const added = [...handed].filter((p) => !known?.params.has(p))
      if (known) added.forEach((p) => known.params.add(p))
      else runners.set(m, { params: handed, terminal, name, at: i })
      return added.length > 0
    }
    for (const [m, list] of calls) {
      list.forEach(({ terminal: t, name }, i) => {
        if (t?.kind === 'jdbc' && t.query) note(m, i, t, name, walk.statement(m, i))
      })
    }
    const called = new Set<MethodInfo>()
    for (let more = runners.size > 0, rounds = 0; more && rounds < 10; rounds++) {
      more = false
      for (const [m, list] of calls) {
        list.forEach((call, i) => {
          const runs = call.targets.flatMap((t) => (t === m ? [] : (runners.get(t) ?? [])))
          const [first] = runs
          if (!first) return
          for (const t of call.targets) called.add(t)
          const params = new Set(runs.flatMap((r) => [...r.params]))
          if (note(m, i, { ...first.terminal, run: first.terminal.run ?? first.name }, first.name, walk.handedOver(m, i, params))) more = true
        })
      }
    }
    for (const [m, { terminal, at }] of runners) if (!called.has(m)) put(m, at, terminal)
  }

  /** The tables that a call adds to its query, and the expressions in which more of them can be found. */
  linkOf(call: CallData, m: MethodInfo): { tables: Expr[]; op: 'read' | 'write'; others: Expr[] } {
    const on = this.receiver(call, m)
    const { name, args } = call
    const starts = !!on && !on.cls && (FACTORY.test(on.base) || on.base === EXPRESSIONS || on.base === SUPPORT)
    if (starts || isQuery(on)) {
      if (SOURCES.test(name)) return { tables: args, op: 'read', others: [] }
      if (JOINS.test(name)) return { tables: args.slice(0, 1), op: 'read', others: args.slice(1) }
      if (starts && CHANGES.test(name)) return { tables: args.slice(0, 1), op: 'write', others: [] }
    }
    if (on?.base === PAGER && name === 'createQuery') return { tables: args, op: 'read', others: [] }
    // new JPAUpdateClause(entityManager, order)
    if (name === '<init>' && isClause(on)) return { tables: args.slice(1, 2), op: 'write', others: [] }
    return { tables: [], op: 'read', others: args }
  }

  /** A query, or a function that gives one. */
  isQueryLike(t: RType | null): boolean {
    return isQuery(t) || isClause(t) || (!!t && !t.cls && /^(?:Function|BiFunction|Supplier|UnaryOperator)$/.test(t.base) && isQuery(t.args.at(-1)))
  }
}

const MAX_DEPTH = 8
const MAX_STEPS = 3000

/** Follows a query from the call that runs it back to its tables: along the chain, through variables, helpers and subqueries. */
class Walk {
  /** For each method: the calls whose chain starts at a variable, and those that a variable is handed to. */
  private readonly uses = new Map<MethodInfo, { rooted: Map<number, CallData[]>; given: Map<number, { call: number; at: number }[]> }>()

  constructor(
    private readonly queries: Queries,
    private readonly program: Program,
    private readonly types: Types,
    private readonly calls: Map<MethodInfo, ResolvedCall[]>,
    private readonly tables: Tables,
  ) {}

  statement(m: MethodInfo, i: number): Found {
    const out: Found = { tables: [], handed: new Set(), seen: new Map(), steps: 0 }
    this.follow(m.calls[i]?.obj, { m, depth: 0 }, out)
    return out
  }

  /** What the arguments say that a method runs. */
  handedOver(m: MethodInfo, i: number, params: Set<number>): Found {
    const out: Found = { tables: [], handed: new Set(), seen: new Map(), steps: 0 }
    const f: Frame = { m, depth: 0 }
    for (const p of params) {
      const arg = m.calls[i]?.args[p]
      if (this.queries.isPart(this.types.typeOf(arg, m))) this.table(arg, 'read', f, out)
      else this.follow(arg, f, out)
    }
    return out
  }

  private isNew(key: unknown, f: Frame, out: Found): boolean {
    const at = f.by?.call ?? f.m
    let seen = out.seen.get(at)
    if (!seen) out.seen.set(at, (seen = new Set()))
    if (seen.has(key) || out.steps++ > MAX_STEPS) return false
    seen.add(key)
    return true
  }

  private usesIn(m: MethodInfo): { rooted: Map<number, CallData[]>; given: Map<number, { call: number; at: number }[]> } {
    let uses = this.uses.get(m)
    if (!uses) {
      const [rooted, given] = [new Map<number, CallData[]>(), new Map<number, { call: number; at: number }[]>()]
      this.uses.set(m, (uses = { rooted, given }))
      const add = <T>(map: Map<number, T[]>, key: number, value: T): void => {
        const list = map.get(key)
        if (list) list.push(value)
        else map.set(key, [value])
      }
      for (const [call, c] of m.calls.entries()) {
        let root = c.obj
        for (let steps = 0; root?.k === 'call' && steps < 500; steps++) root = m.calls[root.i]?.obj
        if (root?.k === 'local') {
          // Of a chain, the last call comes first.
          const list = rooted.get(root.i) ?? []
          const next = list.findIndex((x) => x.obj?.k === 'call' && x.obj.i === call)
          list.splice(next < 0 ? list.length : next, 0, c)
          rooted.set(root.i, list)
        }
        for (const [at, a] of c.args.entries()) if (a.k === 'local') add(given, a.i, { call, at })
      }
    }
    return uses
  }

  private link(call: CallData, f: Frame, out: Found): void {
    if (!this.isNew(call, f, out)) return
    const { tables, op, others } = this.queries.linkOf(call, f.m)
    for (const t of tables) this.table(t, op, f, out)
    for (const e of others) this.follow(e, f, out)
  }

  private follow(e: Expr | undefined, f: Frame, out: Found): void {
    if (!e) return
    switch (e.k) {
      case 'either':
        for (const x of e.of) this.follow(x, f, out)
        return
      case 'lambda':
        return this.follow(e.body, f, out)
      case 'elem':
        return this.follow(e.of, f, out)
      case 'type': {
        const made = f.m.calls.find((c) => c.name === '<init>' && c.obj === e)
        if (made) this.link(made, f, out)
        return
      }
      case 'local':
        return this.variable(e.i, f, out)
      case 'ref':
      case 'call': {
        const call = f.m.calls[e.i]
        if (!call || !this.isNew(e.i, f, out)) return
        const targets = this.calls.get(f.m)?.[e.i]?.targets ?? []
        if (targets.length) {
          if (f.depth < MAX_DEPTH) for (const t of targets) for (const r of t.returns ?? []) this.follow(r, { m: t, depth: f.depth + 1, by: { call, frame: f } }, out)
          return
        }
        this.follow(call.obj, f, out)
        this.link(call, f, out)
      }
    }
  }

  private variable(i: number, f: Frame, out: Found): void {
    const { m } = f
    if (!this.isNew(`local ${i}`, f, out)) return
    const local = m.locals[i]
    const type = this.types.typeOf({ k: 'local', i }, m)
    if (i < m.params.length) {
      if (f.by) this.follow(f.by.call.args[i], f.by.frame, out)
      else if (this.queries.isQueryLike(type)) out.handed.add(i)
    }
    // What starts at a factory are queries of their own.
    if (type && !this.queries.isQueryLike(type) && !this.queries.isPart(type)) return
    this.follow(local?.init, f, out)
    const { rooted, given } = this.usesIn(m)
    for (const c of rooted.get(i) ?? []) this.link(c, f, out)
    for (const e of local?.set ?? []) this.follow(e, f, out)
    // addJoins(query)
    if (f.depth >= MAX_DEPTH) return
    for (const { call, at } of given.get(i) ?? []) {
      for (const t of this.calls.get(m)?.[call]?.targets ?? []) {
        const inside: Frame = { m: t, depth: f.depth + 1, by: { call: m.calls[call] as CallData, frame: f } }
        for (const c of this.usesIn(t).rooted.get(at) ?? []) this.link(c, inside, out)
      }
    }
  }

  private table(e: Expr | undefined, op: 'read' | 'write', f: Frame, out: Found): void {
    if (!e || out.steps++ > MAX_STEPS) return
    const { m } = f
    if (e.k === 'either') return e.of.forEach((x) => this.table(x, op, f, out))
    const type = this.types.typeOf(e, m)
    // new QProduct(path): what it is about is what it is given.
    const init = e.k === 'local' ? m.locals[e.i]?.init : e
    const from = init?.k === 'type' ? m.calls.find((c) => c.name === '<init>' && c.obj === init)?.args[0] : undefined
    if (from && this.queries.isPart(this.types.typeOf(from, m))) return this.table(from, op, f, out)
    const cls = this.queries.entityOf(type)
    if (cls) {
      const table = this.tables.ofEntity(cls)
      if (table) out.tables.push({ name: table.name, op })
      return
    }
    if (e.k === 'local') {
      if (e.i >= m.params.length) return init ? this.table(init, op, f, out) : undefined
      if (f.by) return this.table(f.by.call.args[e.i], op, f.by.frame, out)
      out.handed.add(e.i)
      return
    }
    if (e.k === 'call' && !this.queries.isPart(type)) this.follow(e, f, out)
  }
}
