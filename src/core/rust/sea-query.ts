// The crate sea-query: finds the tables of a statement in the calls that make it.
import type { SqlTable } from '../sql-tables'
import { asSql, snake, type Verb } from './as-sql'
import type { Expr } from './model'
import { scopeIn, type Place, type Places } from './place'
import { isConst, isType, type Program, type RType, type TypeInfo } from './program'
import type { RustCall } from './resolver'
import { tableOfEntity } from './sea-orm-types'

type Read = (at: Place, e: Expr | undefined) => string | undefined
interface Query {
  verb?: Verb
  tables: SqlTable[]
  /** Names that the statement itself gives to its parts. */
  named: Set<string>
}

const START = /(?:^|::)(?:(?:Query|Table)::(select|insert|update|delete|truncate)|(Select|Insert|Update|Delete)Statement::(?:new|default))$/
/** What a function of the library starts: Query::select(). */
export const verbOf = (external: string): Verb | undefined => {
  const start = START.exec(external)
  return (start?.[1] ?? start?.[2]?.toLowerCase()) as Verb | undefined
}
/** Where a table is written, and what is done to it. */
const TABLES: Record<string, [at: number, op: SqlTable['op']]> = {
  from: [0, 'read'], from_as: [0, 'read'], into_table: [0, 'write'], table: [0, 'write'], from_table: [0, 'write'],
  join: [1, 'read'], join_as: [1, 'read'], left_join: [0, 'read'], right_join: [0, 'read'], inner_join: [0, 'read'], full_outer_join: [0, 'read'], cross_join: [0, 'read'],
}
const MAX_DEPTH = 8

/** What the library itself calls a statement. */
export const isSeaQuery = (t: RType | undefined): boolean => !!t && /^(?:(?:Select|Insert|Update|Delete|TableTruncate)Statement|With(?:Clause|Query))$/.test(t.name) && (!t.item || t.item.kind === 'external')
/** They hand out the text, or the text and the values: build_sqlx(PostgresQueryBuilder). */
export const BUILDS = /^(?:build(?:_\w+)?|to_string)$/

export class SeaQuery {
  constructor(
    private readonly program: Program,
    private readonly places: Places,
    private readonly read: Read,
  ) {}

  /** What a statement does and to which tables, as SQL. */
  text(at: Place, e: Expr, before?: number): string | undefined {
    const { verb, tables, named } = this.query(at, e, before, 0)
    return verb && asSql(verb, tables.filter((t) => !named.has(t.name)))
  }

  private query(at: Place, e: Expr, before: number | undefined, depth: number): Query {
    const own: Query = { tables: [], named: new Set() }
    if (depth > MAX_DEPTH) return own
    for (const { at: place, call } of this.places.steps(at, e, before)) {
      if (!call) continue
      const { name, data, external = '' } = call
      const verb = verbOf(external)
      if (verb) own.verb ??= verb
      const { table, tables, named } = this.partOf(place, call)
      own.tables.push(...tables)
      for (const t of named) own.named.add(t)
      for (const a of data.args) {
        if (a === table || !mayHoldQuery(a)) continue
        const inner = this.query(place, a, call.index, depth + 1)
        // Query::with().cte(...).query(select)
        if (name === 'query' && inner.verb) own.verb ??= inner.verb
        own.tables.push(...inner.tables)
        for (const n of inner.named) own.named.add(n)
      }
    }
    return own
  }

  /** The tables that one call adds, and the names that it gives; `table` is the argument that says so. */
  partOf(at: Place, { name, data }: RustCall): { table?: Expr; tables: SqlTable[]; named: string[] } {
    const where = data.on ? TABLES[name] : undefined
    const table = where && data.args[where[0]]
    return {
      ...(table ? { table } : {}),
      tables: table ? this.tableNames(at, table).map((t) => ({ name: t, op: where[1] })) : [],
      named: name === 'table_name' && data.args[0] ? this.tableNames(at, data.args[0]) : [],
    }
  }

  /** Users::Table, (Schema::Table, Users::Table), Alias::new("users"), or one of several. */
  private tableNames(at: Place, e: Expr, depth = 0): string[] {
    if (depth > MAX_DEPTH) return []
    const next = (x: Expr | undefined, place = at): string[] => (x ? this.tableNames(place, x, depth + 1) : [])
    if (e.k === 'tuple') return next(e.of.at(-1))
    if (e.k === 'either') return e.of.flatMap((x) => next(x))
    if (e.k === 'path') {
      const found = this.program.value(e.path, scopeIn(at))
      const of = isType(found) ? found : found && 'variant' in found && found.variant === 'Table' ? found.of : undefined
      if (of && !isConst(found)) return [nameOf(of)]
    }
    if (e.k === 'local') {
      const given = at.given?.get(e.i)
      const from = given ? next(given.e, given.at) : next(at.in.f.data.locals[e.i]?.init)
      return from.length ? from : [`\${${at.in.f.data.locals[e.i]?.name || 'table'}}`]
    }
    if (e.k === 'call') {
      const { data } = at.in.call(e.i)
      if (data.on && /^(?:into_\w+|clone|to_owned|into)$/.test(data.name)) return next(data.on)
      if (!data.on && data.args.length === 1 && /^(?:new|from)$/.test(data.name)) return next(data.args[0])
    }
    return [this.read(at, e) ?? '${table}']
  }
}

/** Plain values are most of what a statement is given. */
const mayHoldQuery = (e: Expr): boolean => !['text', 'type', 'path', 'unknown', 'file'].includes(e.k)

function nameOf(item: TypeInfo): string {
  const { data, name, impls } = item
  const table = data.table ?? tableOfEntity(item)
  if (table) return table
  // What an implementation by hand says is only known by running it.
  return data.derives?.some((d) => d.endsWith('Iden')) || !impls.some((i) => i.trait?.name.endsWith('Iden')) ? snake(name) : `\${${name}}`
}
