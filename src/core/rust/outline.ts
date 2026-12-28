// The declarations of a Rust file as text, to tell which of them differ between two versions.
import type { Node } from 'web-tree-sitter'
import { lineOf } from '../syntax'
import { TEST } from './extract'
import { readTable } from './extract-diesel'
import type { TypeData } from './model'
import { field, ITEMS, kids, typeOf } from './nodes'

export interface RustPart {
  /** type: all of a type but its fields or variants. impl: all of it but its functions and constants. */
  kind: 'function' | 'type' | 'field' | 'const' | 'impl' | 'macro'
  /** Path of the module below that of the file. */
  module: string
  /** The type or trait that it is part of, as it is written. */
  owner: string
  /** Of what is in the impl of a trait. */
  trait: string
  name: string
  line: number
  /** Without comments and with one space between any two tokens. */
  text: string
  /** Constants that a macro declares. */
  declares?: string[]
  /** The macro declares a table for Diesel, which has the name. */
  isTable?: true
  /** An impl that has functions, which speak for themselves. */
  holds?: true
}

/** Attributes that change nothing about what the code does. */
const QUIET = /^#\s*\[\s*(?:allow|warn|deny|expect|forbid|doc|inline|must_use|cold|track_caller|deprecated|rustfmt\s*::\s*\w+|(?:tracing\s*::\s*)?instrument)\b/
/** What these add shows where it is used. */
const QUIET_DERIVES = new Set(['Debug', 'Clone', 'Copy', 'PartialEq', 'Eq', 'PartialOrd', 'Ord', 'Hash', 'Default'])
const TOKENS = /b?r(#*)"[\s\S]*?"\1|"(?:[^"\\]|\\[\s\S])*"|'(?:[^'\\\n]|\\(?:u\{[^}]*\}|x..|.))'|\/\/[^\n]*|\/\*[\s\S]*?\*\/|[\w\u0080-\uffff]+|[^\s\w]/g

/** The formatter adds a comma before a bracket on a line of its own. */
const tokens = (source: string): string =>
  (source.replace(/\r\n?/g, '\n').match(TOKENS) ?? [])
    .filter((t) => !t.startsWith('//') && !t.startsWith('/*'))
    .filter((t, i, all) => t !== ',' || !/^[)\]}>]$/.test(all[i + 1] ?? ''))
    .join(' ')

/** A type as part of a key. */
export const written = (t: TypeData | undefined): string => (t ? `${t.name}${t.args?.length ? `<${t.args.map(written).join()}>` : ''}` : '')

export function outline(root: Node): RustPart[] {
  const out: RustPart[] = []
  if (!root.namedChildren.some((c) => c?.type === 'inner_attribute_item' && /cfg\s*\(\s*test\b/.test(c.text))) addItems(kids(root), '', out)
  return out
}

/** Calls `read` with the attributes above each declaration, but not for what is only there for tests. */
function each(nodes: Node[], read: (n: Node, attributes: Node[]) => void): void {
  let attributes: Node[] = []
  for (const n of nodes) {
    if (n.type === 'attribute_item') attributes.push(n)
    else {
      if (!attributes.some((a) => TEST.test(a.text))) read(n, attributes)
      attributes = []
    }
  }
}

function attributesOf(list: Node[]): string {
  return list
    .flatMap(({ text }) => {
      if (QUIET.test(text)) return []
      const derived = /^#\s*\[\s*derive\s*\(([\s\S]*)\)\s*\]$/.exec(text)?.[1]
      if (derived === undefined) return text
      const names = derived.split(',').map((d) => d.trim()).filter((d) => d && !QUIET_DERIVES.has(d))
      return names.length ? `#[derive(${names.sort().join(', ')})]` : []
    })
    .join('\n')
}

/** Source of a node without some of the nodes in it, and without who may use it. */
function without(n: Node, parts: (Node | null)[]): string {
  let text = ''
  let at = n.startIndex
  for (const p of [...parts, ...kids(n).filter((k) => k.type === 'visibility_modifier')].filter((x) => x !== null).toSorted((a, b) => a.startIndex - b.startIndex)) {
    text += `${n.text.slice(at - n.startIndex, p.startIndex - n.startIndex)}\n`
    at = p.endIndex
  }
  return text + n.text.slice(at - n.startIndex)
}

function addItems(nodes: Node[], module: string, out: RustPart[]): void {
  const at = { module, owner: '', trait: '' }
  each(nodes, (n, attributes) => {
    const id = field(n, 'name')
    const [name, line] = [id?.text ?? '', lineOf(id ?? n)]
    const body = field(n, 'body')
    const above = attributesOf(attributes)
    const kind = ITEMS[n.type]
    if (n.type === 'mod_item') {
      if (body) addItems(kids(body), module ? `${module}::${name}` : name, out)
    } else if (n.type === 'function_item') addFunction(n, attributes, at, name, out)
    else if (kind === 'const') out.push({ ...at, kind, name, line, text: tokens(`${above}\n${without(n, [])}`) })
    else if (kind === 'trait') out.push({ ...at, kind: 'type', name, line, text: tokens(`${above}\n${without(n, [body])}\n${addMembers(body, { ...at, owner: name }, out)}`) })
    else if (kind) {
      out.push({ ...at, kind: 'type', name, line, text: tokens(`${above}\n${without(n, [body])}`) })
      addFields(body, { ...at, owner: name }, out)
    } else if (n.type === 'impl_item') {
      const [owner, trait] = [typeOf(field(n, 'type'))?.name ?? '', written(typeOf(field(n, 'trait')))]
      const own: RustPart = { module, owner, trait, kind: 'impl', name: '', line: lineOf(n), text: '' }
      const from = out.push(own)
      own.text = tokens(`${above}\n${without(n, [body])}\n${addMembers(body, { module, owner, trait }, out)}`)
      if (out.length > from) own.holds = true
    } else if (n.type === 'macro_definition') out.push({ ...at, kind: 'macro', name, line, text: tokens(n.text) })
    else {
      const macro = n.type === 'macro_invocation' ? n : n.type === 'expression_statement' ? kids(n).find((k) => k.type === 'macro_invocation') : undefined
      if (!macro) return
      const declares = [...macro.text.matchAll(/\bstatic\s+(?:ref\s+)?([A-Z]\w*)\s*:/g)].map((m) => m[1] ?? '')
      const called = field(macro, 'macro')?.text ?? ''
      const table = /(?:^|::)(?:table|view)$/.test(called) ? readTable(kids(macro).find((k) => k.type === 'token_tree')?.text.slice(1, -1) ?? '') : undefined
      if (table) out.push({ ...at, kind: 'macro', name: table.name, line: lineOf(macro) + table.line, text: tokens(macro.text), isTable: true })
      else out.push({ ...at, kind: 'macro', name: called, line, text: tokens(macro.text), ...(declares.length ? { declares } : {}) })
    }
  })
}

type Place = Pick<RustPart, 'module' | 'owner' | 'trait'>

/** Returns the source of what is neither a function nor a constant. */
function addMembers(body: Node | null, at: Place, out: RustPart[]): string {
  const rest: string[] = []
  each(kids(body), (n, attributes) => {
    const id = field(n, 'name')
    if (n.type === 'function_item' || n.type === 'function_signature_item') addFunction(n, attributes, at, id?.text ?? '', out)
    else if (n.type === 'const_item') out.push({ ...at, kind: 'const', name: id?.text ?? '', line: lineOf(id ?? n), text: tokens(`${attributesOf(attributes)}\n${without(n, [])}`) })
    else rest.push(attributesOf(attributes), n.text)
  })
  return rest.join('\n')
}

function addFields(body: Node | null, at: Place, out: RustPart[]): void {
  let attributes: Node[] = []
  let i = 0
  for (const n of kids(body)) {
    if (n.type === 'attribute_item') attributes.push(n)
    else if (n.type !== 'visibility_modifier') {
      const name = body?.type === 'ordered_field_declaration_list' ? String(i++) : (field(n, 'name')?.text ?? '')
      out.push({ ...at, kind: 'field', name, line: lineOf(n), text: tokens(`${attributesOf(attributes)}\n${without(n, [])}`) })
      attributes = []
    }
  }
}

/** Functions in a function are parts of their own, as they are on the map. */
function addFunction(n: Node, attributes: Node[], at: Place, name: string, out: RustPart[]): void {
  const inner: Node[] = []
  for (const f of field(n, 'body')?.descendantsOfType('function_item') ?? []) {
    if (f?.parent?.type === 'block' && !inner.some((o) => f.startIndex < o.endIndex)) inner.push(f)
  }
  out.push({ ...at, kind: 'function', name, line: lineOf(field(n, 'name') ?? n), text: tokens(`${attributesOf(attributes)}\n${without(n, inner)}`) })
  for (const f of inner) addFunction(f, [], { ...at, owner: '', trait: '' }, `${name}::${field(f, 'name')?.text ?? ''}`, out)
}
