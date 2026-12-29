import type { Node, Parser } from 'web-tree-sitter'
import { firstError, parse } from '../syntax'
import { Body } from './extract-body'
import type { FunctionData, ImplData, ItemData, ModuleData, RustFileData, TypeData } from './model'
import { snake } from './as-sql'
import { readAliases, readTable, tableOf } from './extract-diesel'
import { entityTypes, relationsOf } from './extract-sea-orm'
import { documentedRoute } from './macro-text'
import { allBounds, boundsOf, field, ITEMS, kids, readUse, typeOf } from './nodes'

export const TEST = /^#\[\s*(?:(?:\w+::)*test\b|(?:\w+::)*rstest\b|cfg\s*\(\s*(?:all\s*\(\s*)?test\b)/
/** To the grammar "&raw" is only the start of "&raw const x", even if there is a variable of this name. */
const readable = (source: string): string => source.replace(/&raw\b(?!\s+(?:const|mut)\b)/g, '&(raw)')
/** #[iden = "users"], #[iden(rename = "users")], #[sea_orm(iden = "users")] */
const IDEN = /^#\[\s*(?:iden|sea_orm)\s*(?:=|\(\s*(?:rename|iden)\s*=)\s*"([^"]+)"/
const IDEN_OF_TABLE = new RegExp(`${IDEN.source.slice(1)}[^\\]]*\\]\\s*Table\\b`)
export const extractRust = (parser: Parser, file: string, source: string): RustFileData =>
  parse(parser, readable(source), (root) => {
    const data: RustFileData = { file, modules: [] }
    const isTest = root.namedChildren.some((c) => c?.type === 'inner_attribute_item' && /cfg\s*\(\s*test\b/.test(c.text))
    if (!isTest) new Extractor(parser, data).module(kids(root), '', 1)
    if (root.hasError) data.syntaxErrorLine = firstError(root)
    return data
  })

export class Extractor {
  private readonly at: ModuleData[] = []

  constructor(
    readonly parser: Parser,
    private readonly data: RustFileData,
  ) {}

  /** The module that is being read. */
  get here(): ModuleData {
    return this.at.at(-1) as ModuleData
  }

  module(nodes: Node[], path: string, line: number): void {
    const m: ModuleData = { path, line, uses: new Map(), globs: [], items: [], impls: [], functions: [] }
    this.data.modules.push(m)
    this.at.push(m)
    this.withAttributes(nodes, (n, attributes) => this.item(n, attributes))
    this.at.pop()
  }

  /** Attributes are nodes before the one they belong to. Leaves out what is only there for tests. */
  private withAttributes(nodes: Node[], read: (n: Node, attributes: Node[]) => void): void {
    let attributes: Node[] = []
    for (const n of nodes) {
      if (n.type === 'attribute_item') attributes.push(n)
      else {
        if (n.type === 'mod_item' && !field(n, 'body') && attributes.some((a) => TEST.test(a.text))) (this.data.testModules ??= []).push([this.here.path, field(n, 'name')?.text].filter(Boolean).join('::'))
        if (!attributes.some((a) => TEST.test(a.text))) read(n, attributes)
        attributes = []
      }
    }
  }

  /** `within` is set for what is declared in a function. */
  item(n: Node, attributes: Node[], within?: { prefix: string; body: Body }): void {
    const { here } = this
    const name = `${within?.prefix ?? ''}${field(n, 'name')?.text ?? ''}`
    const line = (within?.body.shift ?? 0) + (field(n, 'name') ?? n).startPosition.row + 1
    const rename = within ? (path: string): string => within.body.rename(path) : undefined
    const kind = ITEMS[n.type]
    if (kind) {
      const item = this.declaration(kind, n, name, line, attributes, rename, within?.body)
      here.items.push(item, ...entityTypes(item, attributes.map((a) => a.text)))
      // sea_query::enum_def makes an enum with the names of the table and its columns.
      const made = attributes.flatMap((a) => /^#\[\s*(?:\w+::)*enum_def\b(.*)/s.exec(a.text)?.[1] ?? [])[0]
      const said = (key: string): string | undefined => new RegExp(`\\b${key}\\s*=\\s*"([^"]*)"`).exec(made ?? '')?.[1]
      if (made !== undefined) here.items.push({ kind: 'enum', name: `${said('prefix') ?? ''}${name}${said('suffix') ?? 'Iden'}`, line, variants: new Map([['Table', new Map<string, TypeData>()]]), derives: ['Iden'], table: said('table_name') ?? snake(name) })
    }
    else if (n.type === 'function_item') here.functions.push(this.function(n, attributes, name, within?.body))
    else if (n.type === 'impl_item') this.implementation(n, line, rename)
    else if (n.type === 'use_declaration') readUse(field(n, 'argument'), '', (alias, path) => void here.uses.set(alias, path), here.globs)
    else if (n.type === 'mod_item') {
      here.items.push({ kind: 'mod', name, line })
      const body = field(n, 'body')
      if (body) this.module(kids(body), here.path ? `${here.path}::${name}` : name, line)
    } else {
      const macro = n.type === 'macro_invocation' ? n : n.type === 'expression_statement' ? kids(n).find((k) => k.type === 'macro_invocation') : undefined
      const called = macro ? (/\w+$/.exec(field(macro, 'macro')?.text ?? '')?.[0] ?? '') : ''
      const tree = macro && kids(macro).find((k) => k.type === 'token_tree')
      if (!tree) return
      if (called === 'lazy_static' || called === 'thread_local') this.statics(tree)
      else if (called === 'table' || called === 'view') this.table(tree)
      else if (called === 'alias') for (const a of readAliases(tree.text.slice(1, -1))) if (a.name) here.items.push({ kind: 'const', name: a.name, line: tree.startPosition.row + 1, type: { name: 'DieselQuery' }, tableOf: a.table })
    }
  }

  private declaration(kind: ItemData['kind'], n: Node, name: string, line: number, attributes: Node[], rename?: (path: string) => string, body?: Body, shift?: number): ItemData {
    const item: ItemData = { kind, name, line }
    const params = kids(field(n, 'type_parameters')).flatMap((p) => (p.type === 'type_parameter' ? (field(p, 'name')?.text ?? []) : []))
    if (params.length) item.params = params
    const derives = attributes.flatMap((a) => /^#\[\s*derive\s*\(([^)]*)\)/.exec(a.text)?.[1]?.split(',') ?? []).flatMap((d) => d.trim().split('::').at(-1) || [])
    if (derives.length) item.derives = derives
    const content = field(n, 'body')
    if (kind === 'struct' || kind === 'enum') Object.assign(item, tableOf(attributes.map((a) => a.text)))
    if (derives.some((d) => /Iden(?:Static)?$/.test(d))) {
      const table = attributes.flatMap((a) => IDEN.exec(a.text)?.[1] ?? [])[0] ?? IDEN_OF_TABLE.exec(content?.text ?? '')?.[1]
      if (table) item.table = table
    }
    if (kind === 'struct' && derives.includes('Deref')) {
      const field = /#\[\s*deref\b[^\]]*\]\s*(?:#\[[^\]]*\]\s*)*(?:pub\s*(?:\([^)]*\)\s*)?)?(\w+)\s*:/.exec(content?.text ?? '')?.[1]
      if (field) item.deref = field
    }
    if (kind === 'struct') item.fields = fieldsOf(content, rename)
    else if (kind === 'enum') {
      const variants = (item.variants = new Map<string, Map<string, TypeData>>())
      for (const v of kids(content)) if (v.type === 'enum_variant') variants.set(field(v, 'name')?.text ?? '', fieldsOf(field(v, 'body'), rename))
      const relations = derives.includes('DeriveRelation') ? relationsOf(kids(content).flatMap((v) => (v.type === 'enum_variant' ? { name: field(v, 'name')?.text ?? '', attributes: attributesBefore(v) } : []))) : undefined
      if (relations) item.relations = relations
    } else if (kind === 'trait') {
      item.functions = []
      this.members(kids(content), item.functions, (item.consts = []), rename)
      const supers = boundsOf(field(n, 'bounds'), rename)
      if (supers.length) item.supers = supers
    } else {
      const type = typeOf(field(n, 'type'), rename)
      if (type) item.type = type
      if (kind === 'const') {
        const isText = [type, ...(type?.args ?? [])].some((t) => t && /^(?:String|str)$/.test(t.name))
        Object.assign(item, new Body(this, '', body, undefined, shift).constant(field(n, 'value'), isText))
      }
    }
    return item
  }

  private members(nodes: Node[], functions: FunctionData[], consts: ItemData[], rename?: (path: string) => string, types?: Map<string, TypeData>): void {
    this.withAttributes(nodes, (n, attributes) => {
      const name = field(n, 'name')?.text ?? ''
      if (n.type === 'function_item' || n.type === 'function_signature_item') functions.push(this.function(n, attributes, name))
      else if (n.type === 'const_item') consts.push(this.declaration('const', n, name, n.startPosition.row + 1, attributes, rename))
      else if (n.type === 'type_item' && types) {
        const type = typeOf(field(n, 'type'), rename)
        if (type) types.set(name, type)
      }
    })
  }

  private implementation(n: Node, line: number, rename?: (path: string) => string): void {
    const type = typeOf(field(n, 'type'), rename)
    if (!type) return
    const impl: ImplData = { type, line, functions: [] }
    const trait = typeOf(field(n, 'trait'), rename)
    if (trait) impl.trait = trait
    const bounds = allBounds(n, rename)
    if (bounds) impl.bounds = bounds
    const [consts, types]: [ItemData[], Map<string, TypeData>] = [[], new Map()]
    this.members(kids(field(n, 'body')), impl.functions, consts, rename, types)
    if (consts.length) impl.consts = consts
    if (types.size) impl.types = types
    this.here.impls.push(impl)
  }

  private function(n: Node, attributes: Node[], name: string, around?: Body): FunctionData {
    const shift = around?.shift ?? 0
    const f: FunctionData = {
      name,
      line: shift + (field(n, 'name') ?? n).startPosition.row + 1,
      start: shift + (attributes[0] ?? n).startPosition.row + 1,
      endLine: shift + n.endPosition.row + 1,
      hasBody: !!field(n, 'body'),
      params: [],
      locals: [],
      calls: [],
      returns: [],
    }
    const names = attributes.flatMap((a) => /^#\[\s*([\w:]+)/.exec(a.text)?.[1] ?? [])
    if (names.length) f.attributes = names
    const documented = attributes.flatMap((a) => documentedRoute(a.text) ?? [])[0]
    if (documented) f.route = documented
    const body = new Body(this, name, around, f)
    const rename = (path: string): string => body.rename(path)
    const params = kids(field(n, 'parameters')).filter((p) => p.type === 'parameter')
    if (kids(field(n, 'parameters')).some((p) => p.type === 'self_parameter')) f.method = true
    if (field(params[0] ?? null, 'pattern')?.type === 'self') {
      f.method = true
      params.shift()
    }
    const bounds = allBounds(n, rename)
    if (bounds) f.bounds = bounds
    f.params = params.map((p) => typeOf(field(p, 'type'), rename) ?? { name: '_' })
    // #[diesel::dsl::auto_type] fn active() -> _
    const ret = field(n, 'return_type')?.text === '_' ? { name: 'DieselQuery' } : typeOf(field(n, 'return_type'), rename)
    if (ret) f.ret = ret
    body.read(
      params.map((p) => field(p, 'pattern')),
      field(n, 'body'),
    )
    return f
  }

  /** diesel::table! makes a module for a table, with something for the table itself and for each column. */
  private table(tree: Node): void {
    const { here } = this
    const is = readTable(tree.text.slice(1, -1))
    if (!is) return
    const { name, table, columns } = is
    const line = tree.startPosition.row + 1 + is.line
    const path = here.path ? `${here.path}::${name}` : name
    const names = [...new Set([...columns, 'all_columns', 'star'])]
    const add = (at: string, uses: [string, string][], items: ItemData[]): void => void this.data.modules.push({ path: at, line, made: true, uses: new Map(uses), globs: [], items, impls: [], functions: [] })
    here.items.push({ kind: 'mod', name, line })
    add(path, [], [{ kind: 'struct', name: 'table', line, table }, { kind: 'type', name: 'BoxedQuery', line, type: { name: 'DieselQuery' } }, ...names.map((c): ItemData => ({ kind: 'const', name: c, line, type: { name: 'DieselColumn' } }))])
    add(`${path}::dsl`, [...names.map((c): [string, string] => [c, `super::${c}`]), [name, 'super::table']], [])
  }

  /** `static ref NAME: Type = value;` in a macro. */
  private statics(tree: Node): void {
    const shift = tree.startPosition.row
    parse(this.parser, tree.text.slice(1, -1).replace(/\bstatic\s+ref\b/g, 'static'), (root) => {
      for (const n of kids(root)) if (n.type === 'static_item') this.here.items.push(this.declaration('const', n, field(n, 'name')?.text ?? '', shift + n.startPosition.row + 1, [], undefined, undefined, shift))
    })
  }
}

/** Attributes are nodes before the one they belong to. */
function attributesBefore(n: Node): string[] {
  const out: string[] = []
  for (let at = n.previousNamedSibling; at && (at.type === 'attribute_item' || at.type.endsWith('comment')); at = at.previousNamedSibling) if (at.type === 'attribute_item') out.push(at.text)
  return out
}

function fieldsOf(body: Node | null, rename?: (path: string) => string): Map<string, TypeData> {
  const out = new Map<string, TypeData>()
  if (body?.type === 'ordered_field_declaration_list') {
    kids(body)
      .filter((k) => k.type !== 'visibility_modifier' && k.type !== 'attribute_item')
      .forEach((k, i) => out.set(String(i), typeOf(k, rename) ?? { name: '_' }))
  } else for (const k of kids(body)) if (k.type === 'field_declaration') out.set(field(k, 'name')?.text ?? '', typeOf(field(k, 'type'), rename) ?? { name: '_' })
  return out
}
