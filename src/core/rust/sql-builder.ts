// The crate sql_builder: puts a statement together from the calls that make it.
import { ALTERNATIVE, MADE } from '../sql-tables'

/** A call on the builder, with its arguments as far as they are known: "${name}" for the others. */
export interface BuilderCall {
  name: string
  args: string[]
}

const STARTS: Record<string, string> = { select_from: 'SELECT', select_values: 'SELECT', insert_into: 'INSERT INTO', update_table: 'UPDATE', delete_from: 'DELETE FROM' }
const SIDE = /^(?:left|right|full|inner|cross|natural)(?:_outer)?$/
const CONDITION = /^(and|or)_where(?:_(.+))?$/
const COMPARISONS: Record<string, string> = { eq: '=', ne: '<>', gt: '>', ge: '>=', lt: '<', le: '<=', like: 'LIKE', in: 'IN', not_in: 'NOT IN', in_query: 'IN', not_in_query: 'NOT IN', is_null: 'IS NULL', is_not_null: 'IS NOT NULL' }

/** The text, or nothing if it is not known what the statement is about. */
export function composeSql(calls: BuilderCall[]): string | undefined {
  const start = calls.find((c) => c.name in STARTS)
  if (!start) return undefined
  // One or the other: if archived { select_from("a") } else { select_from("b") }
  const starts = calls.filter((c) => c.name === start.name)
  const tables = new Set(starts.flatMap((c) => (c.args[0] ?? '').split(ALTERNATIVE)))
  return [...tables].map((table) => compose(calls, start.name, table)).join(ALTERNATIVE) + MADE
}

function compose(calls: BuilderCall[], start: string, table: string): string {
  const fields: string[] = []
  const sets: string[] = []
  const joins: string[] = []
  const where: string[] = []
  const end: string[] = []
  let [side, tables, source] = ['', table, '']
  for (const { name, args } of calls) {
    const [first = '', second = ''] = args
    const all = listed(first)
    const condition = CONDITION.exec(name)
    if (condition) {
      const [, how = '', kind] = condition
      where.push(`${where.length ? `${how.toUpperCase()} ` : ''}(${kind ? `${first} ${COMPARISONS[kind] ?? '='} ${/^(?:not_)?in/.test(kind) ? `(${second})` : second}` : first})`)
    } else if (SIDE.test(name)) side = `${name.replace('_', ' ').toUpperCase()} `
    else if (/^(?:set_)?fields?$/.test(name)) fields.push(all)
    else if (name === 'set' || name === 'set_str') sets.push(`${first} = ${second}`)
    else if (name === 'and_table') tables += `, ${first}`
    else if (name === 'join') {
      joins.push(`${side}JOIN ${first}`)
      side = ''
    } else if (name === 'on') joins.push(`ON (${first})`)
    else if (name === 'on_eq') joins.push(`ON (${first} = ${second})`)
    else if (name === 'select') source = first
    else if (name === 'group_by') end.push(`GROUP BY ${all}`)
    else if (name === 'having') end.push(`HAVING (${first})`)
    else if (name === 'union' || name === 'union_all') end.push(`${name === 'union' ? 'UNION' : 'UNION ALL'} ${first}`)
    else if (name.startsWith('order_')) end.push(`ORDER BY ${first}`)
    else if (name === 'returning') end.push(`RETURNING ${first}`)
  }
  const verb = STARTS[start] ?? ''
  const conditions = where.length ? ['WHERE', ...where] : []
  const parts =
    start === 'insert_into' ? [verb, tables, fields.length ? `(${fields.join(', ')})` : '', source || 'VALUES ()', ...end]
    : start === 'update_table' ? [verb, tables, 'SET', sets.join(', '), ...conditions, ...end]
    : start === 'delete_from' ? [verb, tables, ...conditions, ...end]
    : [verb, fields.join(', ') || '*', ...(start === 'select_from' ? ['FROM', tables] : []), ...joins, ...conditions, ...end]
  return parts.filter(Boolean).join(' ')
}

const listed = (text: string): string => text.replaceAll(ALTERNATIVE, ', ')
