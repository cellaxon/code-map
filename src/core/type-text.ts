/** A type as written in the source, split into its parts. */
export interface TypeText {
  /** Name without qualifier. */
  base: string
  /** Name as written, without type arguments: may be "Outer.Inner" or fully qualified. */
  name: string
  args: TypeText[]
  /** Array dimensions. */
  dims: number
  /** "?", "? extends T" or "? super T"; the name is then that of the bound. */
  wildcard?: true
}

const cache = new Map<string, TypeText>()

export function parseType(text: string): TypeText {
  const hit = cache.get(text)
  if (hit) return hit
  const parsed = parse(text)
  if (cache.size > 20_000) cache.clear()
  cache.set(text, parsed)
  return parsed
}

function parse(text: string): TypeText {
  let t = text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/@[\w.]+(\([^)]*\))?\s*/g, '')
    .replace(/^\s*(?:final\s+)?(?:\?\s*(?:extends|super)\s+)?/, '')
    .replace(/\s+/g, '')
  let dims = 0
  for (;;) {
    if (t.endsWith('[]')) t = t.slice(0, -2)
    else if (t.endsWith('...')) t = t.slice(0, -3)
    else break
    dims++
  }
  const open = t.indexOf('<')
  const name = open < 0 ? t : t.slice(0, open)
  const args: TypeText[] = []
  if (open >= 0) {
    // Split on the original text: a wildcard argument ("? extends T") needs its spaces.
    const inner = text.slice(text.indexOf('<') + 1, text.lastIndexOf('>'))
    let depth = 0
    let current = ''
    for (const ch of inner) {
      if (ch === '<') depth++
      if (ch === '>') depth--
      if (ch === ',' && depth === 0) {
        args.push(parseType(current))
        current = ''
      } else current += ch
    }
    if (current.trim()) args.push(parseType(current))
  }
  return { base: name.slice(name.lastIndexOf('.') + 1), name, args, dims, ...(/^\s*\?/.test(text) ? { wildcard: true } : {}) }
}

/** Erased simple name, used in method IDs: "java.util.List<Foo>" is "List", "String..." is "String[]". */
export function simpleTypeName(text: string): string {
  const t = parseType(text)
  return t.base + '[]'.repeat(t.dims)
}
