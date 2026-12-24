import type { MapperFileData, StatementData } from './model'
import { ALTERNATIVE } from './sql-tables'

const ATTRS = String.raw`((?:"[^"]*"|'[^']*'|[^>"'])*)`
const MAPPER = new RegExp(String.raw`<mapper\b${ATTRS}>`)
const STATEMENT = new RegExp(String.raw`<(select|insert|update|delete|sql)\b${ATTRS}>`, 'g')
const EMPTY_INCLUDE = new RegExp(String.raw`<include\b((?:"[^"]*"|'[^']*'|[^>"'/])*)/>`, 'g')
const INCLUDE = new RegExp(String.raw`<include\b${ATTRS}>([\s\S]*?)</include\s*>`, 'g')
const PROPERTY = new RegExp(String.raw`<property\b${ATTRS}>`, 'g')
const TAG = new RegExp(String.raw`<(/?)([\w-]+)\b${ATTRS}>`, 'g')
/** Around a mark that stands for an included part. */
const MARK = '\u0002'
const INCLUDED = new RegExp(`${MARK}([^${MARK}]*)${MARK}`, 'g')

const attribute = (attrs: string, name: string): string | undefined => {
  const m = new RegExp(String.raw`(?:^|\s)${name}\s*=\s*(?:"([^"]*)"|'([^']*)')`).exec(attrs)
  return m ? (m[1] ?? m[2]) : undefined
}

/** Blanks out comments and what looks like a tag in CDATA, but keeps every offset and line break. */
const readable = (source: string): string =>
  source.replace(/<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>/g, (s, data?: string) =>
    data === undefined ? s.replace(/[^\n]/g, ' ') : `         ${data.replace(/[<>]/g, ' ')}   `,
  )

/** The SQL in a statement: every optional part is taken as present. */
function sqlOf(body: string, namespace = ''): string {
  const mark = (_: string, attrs: string, inner = ''): string => {
    const refid = attribute(attrs, 'refid') ?? ''
    const properties = [...(typeof inner === 'string' ? inner : '').matchAll(PROPERTY)].map((p) => [attribute(p[1] ?? '', 'name'), attribute(p[1] ?? '', 'value')])
    return ` ${MARK}${JSON.stringify([refid.includes('.') ? refid : `${namespace}.${refid}`, properties])}${MARK} `
  }
  return body
    .replace(EMPTY_INCLUDE, (all, attrs: string) => mark(all, attrs))
    .replace(INCLUDE, mark)
    .replace(/<\/(?:when|if)\s*>(?=\s*<(?:when|otherwise|if)\b)/g, ` ${ALTERNATIVE} `)
    .replace(TAG, (_, end: string, tag: string, attrs: string) => {
      if (tag === 'selectKey') return ' ; '
      if (end) return ' '
      return tag === 'where' || tag === 'set' ? ` ${tag} ` : ` ${attribute(attrs, 'prefix') ?? ''} `
    })
    .replace(/#\{[^}]*\}/g, ' ? ')
    .replace(/&(?:lt|gt|amp|quot|apos);/g, ' ')
}

/** SQL in a Java annotation may use the same tags, inside <script>. */
export const scriptSql = (text: string): string => (text.includes('<script') ? sqlOf(readable(text)) : text.replace(/#\{[^}]*\}/g, ' ? '))

/** Puts the included parts in, which `parts` holds by namespace and ID. */
export function includedSql(sql: string, parts: Map<string, string>, depth = 0): string {
  if (!sql.includes(MARK)) return sql
  return sql.replace(INCLUDED, (_, mark: string) => {
    const [refid, properties] = JSON.parse(mark) as [string, [string, string][]]
    const part = depth < 10 ? parts.get(refid) : undefined
    if (part === undefined) return ' '
    return includedSql(part, parts, depth + 1).replace(/\$\{\s*([\w.]+)\s*\}/g, (all, name: string) => properties.find((p) => p[0] === name)?.[1] ?? all)
  })
}

/** Finds the statements of a MyBatis mapper file. Returns null when the file is not a mapper. */
export function extractMapper(file: string, source: string): MapperFileData | null {
  const text = readable(source)
  const namespace = attribute(MAPPER.exec(text)?.[1] ?? '', 'namespace')
  if (!namespace) return null
  const statements: StatementData[] = []
  const fragments: MapperFileData['fragments'] = []
  let line = 1
  let at = 0
  for (const m of text.matchAll(STATEMENT)) {
    for (; at < m.index; at++) if (text.charCodeAt(at) === 10) line++
    const [all, tag, attrs = ''] = m
    const id = attribute(attrs, 'id')
    if (!id) continue
    const from = m.index + all.length
    const end = attrs.trimEnd().endsWith('/') ? from : text.indexOf(`</${tag}`, from)
    const sql = sqlOf(text.slice(from, end < 0 ? undefined : end), namespace)
    if (tag === 'sql') fragments.push([id, sql])
    else statements.push({ id, tag: tag as StatementData['tag'], line, sql })
  }
  return { file, namespace, statements, fragments }
}
