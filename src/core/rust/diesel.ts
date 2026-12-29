// The library Diesel: finds the tables of a query in the expressions that make it.
import { tableUses, type SqlTable } from '../sql-tables'
import { asSql, snake, type Verb } from './as-sql'
import type { Expr } from './model'
import { scopeIn, type Place, type Places } from './place'
import { isConst, isFunction, isModule, isType, type Program, type RType, type TypeInfo } from './program'
import type { RustCall } from './resolver'

type Read = (at: Place, e: Expr | undefined) => string | undefined
interface Query {
  verb?: Verb
  tables: SqlTable[]
  /** diesel::sql_query("..."), as far as it is known. */
  sql?: { text: string | undefined }
}

/** What sends a query, and is given the connection. */
const RUN = /^(?:first|load|get_result|get_results|execute|load_iter|load_stream|internal_load|save_changes)$/
const STARTS: Record<string, Verb> = { update: 'update', delete: 'delete', insert_into: 'insert', replace_into: 'insert', insert_or_ignore_into: 'insert', select: 'select' }
/** What the derives of Diesel add to a type. */
const OF_TYPE = /^(?:query|as_select|as_returning|belonging_to|table)$/
const DERIVES = new Set(['Identifiable', 'Insertable', 'AsChangeset', 'Selectable', 'HasQuery', 'Associations'])
const DIESEL = /^diesel(?:_async)?(?:$|::)/
const MAX_DEPTH = 8
/** Of all parts of one query. */
const MAX_PARTS = 400

export class Diesel {
  private readonly isUsed: boolean
  private readonly byType = new Map<TypeInfo, string | undefined>()

  constructor(
    private readonly program: Program,
    private readonly places: Places,
    private readonly read: Read,
  ) {
    this.isUsed = [...program.modules.values()].some((m) => tableIn(m) || m.data.globs.some((g) => DIESEL.test(g)) || [...m.data.uses.values()].some((u) => DIESEL.test(u)))
  }

  /** Whether a call may run a query. */
  mayRun({ data, targets, on }: RustCall): boolean {
    return this.isUsed && !!data.on && !data.ref && data.args.length > 0 && !targets.length && RUN.test(data.name) && on?.name !== 'SqlQuery'
  }

  /** What the query does, as SQL; nothing if this is none, or if it is not known. */
  text(at: Place, e: Expr, before?: number): string | undefined {
    const { verb, tables, sql } = this.query(at, e, before, { left: MAX_PARTS }, 0)
    if (sql) return sql.text
    return verb || tables.length ? asSql(verb ?? 'select', tables) : undefined
  }

  /** order.save_changes(conn) */
  saved(at: Place, e: Expr): string | undefined {
    const table = this.ofValue(at, e)
    return table && asSql('update', [{ name: table, op: 'write' }])
  }

  private query(at: Place, e: Expr, before: number | undefined, budget: { left: number }, depth: number): Query {
    const own: Query = { tables: [] }
    if (depth > MAX_DEPTH || budget.left-- <= 0) return own
    const add = (name: string | undefined, op: SqlTable['op']): void => void (name && own.tables.push({ name, op }))
    for (const { at: place, call, path } of this.places.steps(at, e, before, (c) => this.mayRun(c) && 'before')) {
      if (!call) {
        add(this.named(place, path), 'read')
        continue
      }
      const { data, name, external = '', index } = call
      const inner = (x: Expr): Query => this.query(place, x, index, budget, depth + 1)
      const rest = [...data.args]
      if (data.ref) add(this.named(place, data.path), 'read')
      else if (data.on ? name === 'insert_into' : name in STARTS && (external === name || DIESEL.test(external))) {
        own.verb = STARTS[name] as Verb
        const to = name === 'select' ? undefined : rest.shift()
        if (to) {
          // update(orders::table.filter(...)), delete(&order)
          const [first, ...others] = inner(to).tables
          add(first?.name ?? this.ofValue(place, to), 'write')
          own.tables.push(...others)
        }
      } else if (!data.on && name === 'sql_query') own.sql ??= { text: this.read(place, rest.shift()) }
      else if (!data.on && name === 'sql') for (const t of tableUses(this.read(place, rest.shift()) ?? '')) add(t.name, t.op)
      else if (!data.on && OF_TYPE.test(name)) {
        const type = this.program.type({ name: (data.path ?? '').slice(0, -name.length - 2) }, scopeIn(place))
        add(this.ofType(type), 'read')
        const item = type?.item
        if (item && name === 'query') for (const b of item.data.base ?? []) add(this.at(b, item.module), 'read')
      }
      for (const a of rest) if (mayHoldTable(a)) own.tables.push(...inner(a).tables)
    }
    return own
  }

  /** The table of orders::table, or of a column such as orders::id. */
  private named(at: Place, path = ''): string | undefined {
    const found = this.program.value(path, scopeIn(at))
    if (isType(found)) return found.name === 'table' ? found.data.table : undefined
    if (!isConst(found)) return undefined
    const { const: item, module } = found
    // diesel::alias!(orders as others)
    return item.tableOf ? this.at(item.tableOf, module) : item.type?.name === 'DieselColumn' ? tableIn(module) : undefined
  }

  private at(path: string, module: TypeInfo['module']): string {
    const m = this.program.find(path, module, 'type')
    return (isModule(m) ? tableIn(m) : undefined) ?? path.slice(path.lastIndexOf(':') + 1)
  }

  private ofType(t: RType | undefined): string | undefined {
    const item = this.program.strip(t)?.item
    if (!item) return undefined
    if (!this.byType.has(item)) {
      const { tableOf, derives } = item.data
      // Without a name it is "orders" for Order, if there is such a table: one that only holds others has none.
      const usual = `${snake(item.name)}s`
      const isUsual = !tableOf && derives?.some((d) => DERIVES.has(d)) && isModule(this.program.find(usual, item.module, 'type'))
      this.byType.set(item, tableOf ? this.at(tableOf, item.module) : isUsual ? this.at(usual, item.module) : undefined)
    }
    return this.byType.get(item)
  }

  private ofValue(at: Place, e: Expr): string | undefined {
    const given = e.k === 'self' ? at.given?.get('self') : e.k === 'local' ? at.given?.get(e.i) : undefined
    return this.ofType(e.k === 'self' && at.on ? at.on : at.in.typeOf(e)) ?? (given && this.ofValue(given.at, given.e))
  }
}

export const isDieselQuery = (t: RType | undefined): boolean => !!t && ((t.name === 'DieselQuery' && !t.item) || (t.name === 'table' && !!t.item?.data.table))

const tableIn = (m: TypeInfo['module']): string | undefined => {
  const t = m.types.get('table')
  return isType(t) && !isFunction(t) ? t.data.table : undefined
}
const mayHoldTable = (e: Expr): boolean => !['text', 'type', 'unknown', 'file'].includes(e.k)
