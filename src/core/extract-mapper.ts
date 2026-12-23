import type { MapperFileData, StatementData } from './model'

const ATTRS = String.raw`((?:"[^"]*"|'[^']*'|[^>"'])*)`
const MAPPER = new RegExp(String.raw`<mapper\b${ATTRS}>`)
const STATEMENT = new RegExp(String.raw`<(select|insert|update|delete)\b${ATTRS}>`, 'g')

const attribute = (attrs: string, name: string): string | undefined => {
  const m = new RegExp(String.raw`(?:^|\s)${name}\s*=\s*(?:"([^"]*)"|'([^']*)')`).exec(attrs)
  return m ? (m[1] ?? m[2]) : undefined
}

/** Finds the statements of a MyBatis mapper file. Returns null when the file is not a mapper. */
export function extractMapper(file: string, source: string): MapperFileData | null {
  // Blank out comments and CDATA but keep every line break, so offsets still give the right line.
  const text = source.replace(/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>/g, (s) => s.replace(/[^\n]/g, ' '))
  const namespace = attribute(MAPPER.exec(text)?.[1] ?? '', 'namespace')
  if (!namespace) return null
  const statements: StatementData[] = []
  let line = 1
  let at = 0
  for (const m of text.matchAll(STATEMENT)) {
    for (; at < m.index; at++) if (text.charCodeAt(at) === 10) line++
    const id = attribute(m[2] ?? '', 'id')
    if (id) statements.push({ id, tag: m[1] as StatementData['tag'], line })
  }
  return { file, namespace, statements }
}
