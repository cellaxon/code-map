import type { MapperElement, MapperFileData, StatementData } from './model'
import { ALTERNATIVE } from '../sql-tables'
import { dedent } from '../sql-text'

const ATTRS = String.raw`((?:"[^"]*"|'[^']*'|[^>"'])*)`
const MAPPER = new RegExp(String.raw`<mapper\b${ATTRS}>`)
const STATEMENT = new RegExp(String.raw`<(select|insert|update|delete|sql)\b${ATTRS}>`, 'g')
const ELEMENT = new RegExp(String.raw`<(select|insert|update|delete|sql|resultMap|parameterMap)\b${ATTRS}>`, 'g')
const ELEMENT_START = new RegExp(`^${ELEMENT.source}`)
/** Attributes that name another element, and its kind. */
const USES: [name: string, kind: string][] = [['refid', 'sql'], ['resultMap', 'map'], ['extends', 'map'], ['parameterMap', 'map'], ['select', 'statement']]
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
  return { file, namespace, statements, fragments, elements: elementsOf(text, namespace).map(({ from: _, to: __, ...e }) => e) }
}

const kindOf = (tag: string): string => (tag === 'sql' ? 'sql' : tag.endsWith('Map') ? 'map' : 'statement')

/** `text` must be readable; the offsets are the same as in the source. */
function elementsOf(text: string, namespace: string): (MapperElement & { from: number; to: number })[] {
  const out: (MapperElement & { from: number; to: number })[] = []
  let line = 1
  let at = 0
  const full = (id: string): string => (id.includes('.') ? id : `${namespace}.${id}`)
  for (const m of text.matchAll(ELEMENT)) {
    for (; at < m.index; at++) if (text.charCodeAt(at) === 10) line++
    const [all, tag = '', attrs = ''] = m
    const id = attribute(attrs, 'id')
    if (!id) continue
    const from = m.index
    const close = attrs.trimEnd().endsWith('/') ? from + all.length : text.indexOf(`</${tag}`, from)
    const to = close < 0 ? text.length : close
    const uses = new Set<string>()
    for (const [, , , inner = ''] of text.slice(from, to).matchAll(TAG)) {
      for (const [name, kind] of USES) for (const used of (attribute(inner, name) ?? '').split(',')) if (used.trim()) uses.add(`${kind}:${full(used.trim())}`)
    }
    out.push({ key: `${kindOf(tag)}:${namespace}.${id}`, tag, id, line, uses: [...uses], from, to })
  }
  return out
}

/** What an element of a mapper file holds, just as it is written. */
export function mapperText(source: string, key: string): string | undefined {
  const text = readable(source)
  const namespace = attribute(MAPPER.exec(text)?.[1] ?? '', 'namespace')
  const element = namespace ? elementsOf(text, namespace).find((e) => e.key === key) : undefined
  const inner = element && source.slice(element.from, element.to)
  return inner && dedent(inner.slice(ELEMENT_START.exec(inner)?.[0].length))
}

/** The elements of a mapper file with their source, without comments and line breaks; none when it is not a mapper. */
export function mapperParts(source: string): (Pick<MapperElement, 'key' | 'tag' | 'id' | 'line'> & { text: string })[] {
  const text = readable(source)
  const namespace = attribute(MAPPER.exec(text)?.[1] ?? '', 'namespace')
  if (!namespace) return []
  return elementsOf(text, namespace).map(({ key, tag, id, line, from, to }) => ({ key, tag, id, line, text: source.slice(from, to).replace(/<!--[\s\S]*?-->/g, ' ').replace(/\s+/g, ' ').trim() }))
}
