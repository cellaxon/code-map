// The library SeaORM: finds the tables of a query in the calls that make it.
import type { SqlTable } from '../sql-tables'
import { asSql, type Verb } from './as-sql'
import type { CallData, Expr, FunctionData } from './model'
import { scopeIn, type Place, type Places } from './place'
import type { ModuleInfo, Program, RType, TypeInfo } from './program'
import type { RustCall } from './resolver'
import { beside, entityOf, isOrmQuery, startOf, tableOfEntity } from './sea-orm-types'
import { isSeaQuery, verbOf, type SeaQuery } from './sea-query'

/** What a value that is handed on is: a query, a statement for the connection, a row, or SQL. */
export type Source = 'orm' | 'raw' | 'row' | 'text'
type Read = (at: Place, e: Expr | undefined) => string | undefined
interface Query {
  verb?: Verb
  tables: SqlTable[]
  /** Names that the statement itself gives to its parts. */
  named: Set<string>
  /** Written as SQL, as far as it is known. */
  sql?: { text: string | undefined }
}

/** What sends a query, and is given the connection. */
const RUN = /^(?:one|all|exec|exec_with_returning\w*|exec_without_returning|count|stream|stream_partial_model|paginate)$/
/** The same for SQL, or for a statement of sea-query. */
const RAW = /^(?:execute|query_one|query_all|stream)(?:_raw)?$/
/** What a row does with itself. */
const OF_ROW: Record<string, Verb> = { insert: 'insert', update: 'update', save: 'update', delete: 'delete' }
const ROW = /^(?:Active)?Model(?:Trait|Behavior)$/
const LOAD = /^load_(?:one|many|many_to_many)$/
const RELATED = /^(?:find_also_related|find_with_related|find_both_related|find_related|and_also_related|and_with_related|find_also|left_join|right_join|inner_join|full_outer_join|with)$/
const LINKED = /^find_(?:also_|with_)?linked$/
const JOIN = /^join(?:_as)?(?:_rev)?$/
const SEA_ORM = /^sea_orm(?:$|::)/
const CONNECTION = /^(?:DatabaseConnection|DatabaseTransaction|DatabaseExecutor|DbConn|SchemaManagerConnection|ConnectionTrait|RestrictedConnection|RestrictedTransaction)$/
const BUILDER = /(?:^|::)(Insert|Update|Delete)::(one|many|by_id)$/
/** Statement::from_string(backend, sql) */
const OF_TEXT = /^from_(?:string|sql_and_values)/
const MAX_DEPTH = 8
/** Of all parts of one query. */
const MAX_PARTS = 400

export class SeaOrm {
  private readonly isUsed: boolean

  constructor(
    private readonly program: Program,
    private readonly places: Places,
    private readonly read: Read,
    private readonly seaQuery: SeaQuery,
  ) {
    this.isUsed = [...program.modules.values()].some((m) => m.data.globs.some((g) => SEA_ORM.test(g)) || [...m.data.uses.values()].some((u) => SEA_ORM.test(u)))
  }

  isConnection(t: RType | undefined): boolean {
    const at = this.program.strip(t)
    return !!at && [at, ...(at.also ?? [])].some((x) => CONNECTION.test(x.name))
  }

  isRaw({ data, on }: RustCall): boolean {
    return RAW.test(data.name) && !isOrmQuery(this.program.strip(on))
  }

  /** Whether a call may run a query. */
  mayRun(call: RustCall): boolean {
    const { data, targets, on } = call
    const [first] = data.args
    if (!this.isUsed || !data.on || data.ref || !first || targets.length || first.k === 'closure' || first.k === 'text') return false
    const { name } = data
    const type = this.program.strip(on)
    if (LOAD.test(name)) return true
    // fn remove<M: ModelTrait>(model: M, db: &DbConn) { model.delete(db) }
    if (name in OF_ROW) return !!entityOf(type) || (!!type && [type, ...(type.also ?? [])].some((t) => ROW.test(t.name)))
    // iter().all(...) is something else.
    return isOrmQuery(type) ? RUN.test(name) : (RUN.test(name) || RAW.test(name)) && (!type || type.name === '?' || type.item?.kind === 'external' || this.isConnection(type))
  }

  /** What a call that runs something does, as SQL; nothing if it is not known. */
  text(at: Place, call: RustCall, i: number): string | undefined {
    const { name, on, args } = call.data
    if (LOAD.test(name)) return this.toSql({ verb: 'select', tables: args.slice(0, name === 'load_many_to_many' ? 2 : 1).flatMap((a) => this.tableOf(at, a)), named: new Set() })
    const verb = OF_ROW[name]
    if (verb && on) return this.row(at, on, name)
    return this.isRaw(call) ? this.raw(at, args[0], i) : this.query(at, on, i)
  }

  /** What a function of a row does. */
  row(at: Place, e: Expr, name: string): string | undefined {
    const [verb, table] = [OF_ROW[name], tableOfEntity(this.entityIn(at, e))]
    return verb && table && asSql(verb, [{ name: table, op: 'write' }])
  }

  /** What the statement of a call is made from, for a function that may have been handed it. */
  source(f: FunctionData, call: RustCall): { e: Expr | undefined; of: Source } {
    const { name, on, args } = call.data
    const isRaw = this.isRaw(call)
    const e = isRaw ? args[0] : on
    if (name in OF_ROW) return { e, of: 'row' }
    for (let at = e, left = MAX_PARTS; at && left; left--) {
      if (at.k === 'try') at = at.of
      else if (at.k === 'local' && at.i >= f.params.length) at = f.locals[at.i]?.init
      else if (at.k === 'call') {
        const c: CallData | undefined = f.calls[at.i]
        if (c && (c.on ? /^(?:build|from_raw_sql)$/ : /^find_by_statement$/).test(c.name)) return this.source(f, { ...call, on: undefined, data: { ...c, name: 'execute', args: c.args } })
        if (c && !c.on && OF_TEXT.test(c.name)) return { e: c.args[1], of: 'text' }
        at = c?.on
      } else break
    }
    return { e, of: isRaw ? 'raw' : 'orm' }
  }

  /** The statement that is sent with the connection. */
  raw(at: Place, e: Expr | undefined, before?: number): string | undefined {
    if (!e) return undefined
    const type = this.program.strip(at.in.typeOf(e))
    if (isSeaQuery(type) || isOrmQuery(type)) return this.query(at, e, before)
    for (const { at: place, call } of this.places.steps(at, e, before)) {
      if (!call) continue
      const { data, name, index } = call
      if (!data.on && OF_TEXT.test(name)) return this.read(place, data.args[1])
      if (data.macro && name === 'raw_sql') return this.read(place, data.args.at(-1))
      // db.get_database_backend().build(&query)
      if (data.on && name === 'build') return this.query(place, data.args[0], index)
    }
    return undefined
  }

  /** order::Entity::find().find_also_related(customer::Entity) */
  query(at: Place, e: Expr | undefined, before?: number): string | undefined {
    return e && this.toSql(this.parts(at, e, before, { left: MAX_PARTS }, 0))
  }

  /** What the type alone says: Select<order::Entity>. */
  byType(t: RType | undefined): string | undefined {
    const type = this.program.strip(t)
    if (!type || !isOrmQuery(type)) return undefined
    const verb: Verb = /insert/i.test(type.name) ? 'insert' : type.name.startsWith('Update') ? 'update' : /delete/i.test(type.name) ? 'delete' : 'select'
    const tables = type.args.flatMap((a) => tableOfEntity(entityOf(a)) ?? [])
    return tables.length ? asSql(verb, tables.map((name, i) => ({ name, op: verb === 'select' || i ? 'read' : 'write' }))) : undefined
  }

  /** order.find_related(line::Entity): a query of its own, whatever else is done with the order. */
  private isOfRow({ data, on }: RustCall): boolean {
    return (data.name === 'find_related' || data.name === 'find_linked') && !isOrmQuery(this.program.strip(on))
  }

  private toSql({ verb, tables, named, sql }: Query): string | undefined {
    const own = tables.filter((t) => !named.has(t.name))
    return sql ? sql.text : verb && own.length ? asSql(verb, own) : undefined
  }

  private parts(at: Place, e: Expr, before: number | undefined, budget: { left: number }, depth: number): Query {
    const own: Query = { tables: [], named: new Set() }
    if (depth > MAX_DEPTH || budget.left-- <= 0) return own
    const reads = (tables: SqlTable[]): void => void own.tables.push(...tables)
    for (const { at: place, call } of this.places.steps(at, e, before, (c) => (this.mayRun(c) ? 'before' : this.isOfRow(c) && 'at'))) {
      if (!call) continue
      const { data, name, external = '', index } = call
      let rest = data.args
      if (data.on) {
        const on = this.program.strip(call.on)
        if (isSeaQuery(on)) {
          const { tables, named } = this.seaQuery.partOf(place, call)
          reads(tables)
          for (const n of named) own.named.add(n)
        } else if (RELATED.test(name)) {
          if (name === 'find_related') own.verb ??= 'select'
          const to = this.entityIn(place, rest[0])
          if (to) {
            const between = this.between(entityOf(isOrmQuery(on) ? this.program.strip(on?.args[0]) : on), to)
            reads(name === 'find_related' ? [...asRead(to), ...between] : [...between, ...asRead(to)])
            rest = rest.slice(1)
          }
        } else if (JOIN.test(name)) reads(this.relations(place, rest[1], index))
        else if (LINKED.test(name)) {
          own.verb ??= 'select'
          const linked = this.linked(place, rest[0])
          reads(name === 'find_linked' ? linked.toReversed() : linked)
        } else if (name === 'from_raw_sql') own.sql ??= { text: this.raw(place, rest[0], index) }
      } else if (name === 'find_by_statement') own.sql ??= { text: this.raw(place, rest[0], index) }
      else {
        const built = BUILDER.exec(external)
        const verb = verbOf(external) ?? (built ? (built[1]?.toLowerCase() as Verb) : startOf(name))
        const entity = built ? this.entityIn(place, rest[0]) : startOf(name) ? this.ownerOf(place, call) : undefined
        if (verb && (entity || verbOf(external))) own.verb ??= verb
        const table = tableOfEntity(entity)
        if (table && verb) own.tables.push({ name: table, op: verb === 'select' ? 'read' : 'write' })
      }
      for (const a of rest) {
        if (!mayHoldQuery(a)) continue
        const inner = this.parts(place, a, index, budget, depth + 1)
        reads(inner.tables.map((t) => (own.verb ? { ...t, op: 'read' } : t)))
        for (const n of inner.named) own.named.add(n)
        // Query::with().cte(...).query(select)
        if (name === 'query' && inner.verb) own.verb ??= inner.verb
      }
    }
    return own
  }

  // --- entities ------------------------------------------------------------------------------------------------------

  /** The entity that is written, or that a value is a row of. */
  private entityIn(at: Place, e: Expr | undefined): TypeInfo | undefined {
    if (!e) return undefined
    const own = this.rowIn(e.k === 'list' ? at.in.typeOf(e.of) : at.in.typeOf(e))
    if (own || (e.k !== 'local' && e.k !== 'self')) return own
    const given = at.given?.get(e.k === 'self' ? 'self' : e.i)
    return given && this.entityIn(given.at, given.e)
  }

  /** order::Entity::find() */
  private ownerOf(at: Place, { data, name }: RustCall): TypeInfo | undefined {
    const owner = (data.path ?? '').slice(0, -name.length - 2)
    return owner ? entityOf(this.program.type({ name: owner }, scopeIn(at))) : undefined
  }

  /** Option<Model>, Vec<ActiveModel> */
  private rowIn(t: RType | undefined): TypeInfo | undefined {
    let at = this.program.strip(t)
    while (at && /^(?:Option|Result|Vec|\[\])$/.test(at.name) && !at.item) at = this.program.strip(at.args[0])
    return entityOf(at)
  }

  private tableOf(at: Place, e: Expr | undefined): SqlTable[] {
    return asRead(this.entityIn(at, e))
  }

  /** The table that connects two others: impl Related<tag::Entity> for Entity { fn via() ... } */
  private between(from: TypeInfo | undefined, to: TypeInfo): SqlTable[] {
    for (const i of from?.impls ?? []) {
      if (i.trait?.name !== 'Related' || i.trait.args[0]?.item !== to) continue
      const via = i.methods.find((f) => f.name === 'via')
      if (!via) continue
      const at = this.places.of(via)
      return via.data.returns.flatMap((r) => this.relations(at, r)).filter((t) => t.name !== tableOfEntity(from) && t.name !== tableOfEntity(to))
    }
    return []
  }

  /** order::Relation::Customer.def(): both sides, of which the query already has one. */
  private relations(at: Place, e: Expr | undefined, before?: number): SqlTable[] {
    return this.places.steps(at, e, before).flatMap(({ at: place, path, call }) => {
      if (call) {
        const { name, data } = call
        const [first] = data.args
        if (name === 'Some' && first) return this.relations(place, first, call.index)
        // Entity::has_many(order::Entity)
        return /^(?:belongs_to|has_many|has_one)$/.test(name) ? [...asRead(this.ownerOf(place, call)), ...this.tableOf(place, first)] : []
      }
      const found = this.program.value(path, scopeIn(place))
      if (!found || !('variant' in found)) return []
      const { of, variant } = found
      const other = of.data.relations?.get(variant)
      return [...asRead(beside(of, 'Entity')), ...(other ? asRead(this.named(other, of.module)) : [])]
    })
  }

  /** impl Linked for OrderToTag { type ToEntity = tag::Entity; fn link(&self) -> Vec<RelationDef> { vec![...] } } */
  private linked(at: Place, e: Expr | undefined): SqlTable[] {
    const item = this.program.strip(at.in.typeOf(e))?.item
    const link = item?.impls.find((i) => i.trait?.name === 'Linked')
    if (!link) return []
    const own = link.methods.find((f) => f.name === 'link')
    const to = this.program.type(link.data.types?.get('ToEntity'), { module: link.module })
    return [...(own?.data.returns ?? []).flatMap((r) => this.relations(this.places.of(own!), r)), ...asRead(entityOf(to))]
  }

  private named(path: string, module: ModuleInfo): TypeInfo | undefined {
    return entityOf(this.program.type({ name: path }, { module }))
  }
}

const asRead = (entity: TypeInfo | undefined): SqlTable[] => {
  const table = tableOfEntity(entity)
  return table ? [{ name: table, op: 'read' }] : []
}
/** Plain values are most of what a query is given. */
const mayHoldQuery = (e: Expr): boolean => !['text', 'type', 'path', 'unknown', 'file'].includes(e.k)
