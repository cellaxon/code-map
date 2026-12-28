// Reads what Diesel is told in macros and attributes, from their text.

export interface DeclaredTable {
  /** Of the module that the macro makes. */
  name: string
  /** In the database. */
  table: string
  /** Lines before it in the text. */
  line: number
  columns: string[]
}

const NAME = String.raw`(?:r#)?[A-Za-z_]\w*`
/** #[sql_name = "Orders"] shop.orders (id) { */
const HEAD = new RegExp(String.raw`^((?:\s*#\[[^\]]*\])*)\s*(?:(${NAME})\s*\.\s*)?(${NAME})\s*(?:\([^)]*\)\s*)?\{`)

/** Keeps the lines. */
const withoutComments = (text: string): string => text.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '))

/** What table! { ... } declares; nothing if this is a macro of the same name for something else. */
export function readTable(text: string): DeclaredTable | undefined {
  const source = withoutComments(text)
  const uses = /^(?:\s*use\s[^;]*;)*/.exec(source)?.[0].length ?? 0
  const head = HEAD.exec(source.slice(uses))
  if (!head) return undefined
  const [whole, attributes = '', schema, name = ''] = head
  const columns = [...source.slice(uses + whole.length).matchAll(new RegExp(`(${NAME})\\s*->`, 'g'))].map((m) => m[1] ?? '')
  if (!columns.length) return undefined
  const table = /\bsql_name\s*=\s*"([^"]+)"/.exec(attributes)?.[1] ?? name.replace(/^r#/, '')
  const before = source.slice(0, uses + attributes.length + whole.slice(attributes.length).search(/\S/))
  return { name, table: schema ? `${schema}.${table}` : table, line: before.split('\n').length - 1, columns }
}

/** alias!(users as others) or alias!(const OTHERS: Alias<Others> = users as others): what it is called, if it gets a name, and the table. */
export const readAliases = (text: string): { name?: string; table: string }[] =>
  [...withoutComments(text).matchAll(/(?:\bconst\s+(\w+)\s*:[^=]*=\s*)?([\w:]+)\s+as\s+\w+/g)].map((m) => ({ ...(m[1] ? { name: m[1] } : {}), table: m[2] ?? '' }))

/** #[diesel(table_name = orders)] or #[table_name = "orders"], and what the queries of the type start from. */
export function tableOf(attributes: string[]): { tableOf?: string; base?: string[] } {
  const all = attributes.filter((a) => /\bdiesel\s*\(|^#\[\s*table_name\b/.test(a)).join('\n')
  const name = /\btable_name\s*=\s*"?([\w:#]+)/.exec(all)?.[1]
  const base = [...(/\bbase_query\s*=([\s\S]*)/.exec(all)?.[1] ?? '').matchAll(/([\w:]+)::table\b/g)].map((m) => m[1] ?? '')
  return { ...(name ? { tableOf: name } : {}), ...(base.length ? { base } : {}) }
}
