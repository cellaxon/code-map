// To the grammar the inside of a macro is only tokens. Most macros take something close to the arguments of a call,
// so this turns what is written there into just that. Lines stay where they are.

const TOKEN = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|[bc]?r(#*)"[\s\S]*?"\1|[bc]?"(?:[^"\\]|\\[\s\S])*"|b?'(?:[^'\\\n]|\\[^'\n]+|\\')'|'\w+|=>|::|\w+|\s+|[\s\S]/g
const isBlank = (t: string): boolean => /^(?:\s|\/\/|\/\*)/.test(t)
const CLOSES: Record<string, string> = { '(': ')', '[': ']', '{': '}' }

export function asArguments(macro: string, text: string): string {
  const tokens: string[] = text.match(TOKEN) ?? []
  return macro === 'json' ? jsonArguments(tokens) : plainArguments(tokens, macro === 'select')
}

const nextOf = (tokens: string[], i: number): string => {
  for (let at = i + 1; at < tokens.length; at++) if (!isBlank(tokens[at] ?? '')) return tokens[at] ?? ''
  return ''
}

/** `pattern => value` and `value; count` as two arguments; without what tracing puts before a value (`%id`, `?error`) and labels (`target: "x"`). */
function plainArguments(tokens: string[], isSelect: boolean): string {
  let out = ''
  let depth = 0
  let before = ','
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i] ?? ''
    if (isBlank(t)) {
      out += t
      continue
    }
    let put = t
    if (t in CLOSES) depth++
    else if (t === ')' || t === ']' || t === '}') depth--
    if (!depth) {
      if (t === '=>' || t === ';') put = ','
      else if ((t === '%' || t === '?') && (before === ',' || before === '=')) put = ''
      else if (before === ',' && /^[a-z]\w*$/.test(t) && tokens[i + 1] === ':') {
        i++
        put = ''
      } else if (isSelect && t === '}' && !['', ','].includes(nextOf(tokens, i))) put = '},'
    }
    out += put
    if (put) before = put.endsWith(',') ? ',' : t
  }
  return out
}

/** The values of a JSON object, in brackets where the object was. */
function jsonArguments(tokens: string[]): string {
  let out = ''
  const open: ('object' | 'list' | 'code')[] = []
  let before = ''
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i] ?? ''
    if (isBlank(t)) {
      out += t
      continue
    }
    const inside = open.at(-1) ?? 'list'
    let put = t
    if (inside === 'object' && (before === '{' || before === ',') && t !== '}') {
      // The key: everything up to the colon.
      for (let depth = 0; i < tokens.length; i++) {
        const k = tokens[i] ?? ''
        if (k in CLOSES) depth++
        else if (k === ')' || k === ']' || k === '}') depth--
        if (isBlank(k)) out += k
        if ((k === ':' && !depth) || depth < 0) break
      }
      before = ':'
      continue
    }
    const isValue = inside !== 'code' && ['', ',', ':', '[', '{'].includes(before)
    if (t === '{') {
      open.push(isValue ? 'object' : 'code')
      if (isValue) put = '('
    } else if (t === '[' || t === '(') open.push(t === '[' && isValue ? 'list' : 'code')
    else if (t === '}' || t === ']' || t === ')') {
      if (open.pop() === 'object') put = ')'
    }
    out += put
    before = t
  }
  return out
}
