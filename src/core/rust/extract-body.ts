import type { Node } from 'web-tree-sitter'
import { parse } from '../syntax'
import type { Extractor } from './extract'
import { readAliases } from './extract-diesel'
import { asArguments } from './macro-text'
import type { CallData, Expr, FunctionData, ItemData, LocalData } from './model'
import { field, isItem, kids, pathOf, readUse, typeOf } from './nodes'
import { takesHandler } from './verbs'

const UNKNOWN: Expr = { k: 'unknown' }
const ofType = (name: string): Expr => ({ k: 'type', type: { name } })
const LITERALS: Record<string, Expr> = { integer_literal: ofType('i32'), float_literal: ofType('f64'), boolean_literal: ofType('bool'), char_literal: ofType('char') }
/** They hold nothing that is worked out. */
const SILENT = new Set(['attribute_item', 'inner_attribute_item', 'label', 'lifetime', 'token_tree', 'macro_definition', 'empty_statement', 'continue_expression', 'line_comment', 'block_comment'])
/** Macros that only put text together from their arguments. */
const FORMATS = /^(?:format|format_args|formatcp|concat|concatcp|write|writeln|const_format)$/
/** SQLx: the type of a row comes first. */
const TYPE_FIRST = /^query_(?:file_)?as(?:_unchecked)?$/
/** Of a longer list the first ones have to do. */
const MAX_LIST = 200
const ESCAPES: Record<string, string> = { n: '\n', t: '\t', r: '\r', '0': '\0' }

const isText = (e: Expr | undefined): boolean => e?.k === 'text' || e?.k === 'join'
const isFunctionName = (path: string): boolean => /^[a-z_]\w*$/.test(path.slice(path.lastIndexOf(':') + 1)) && !/^(?:self|super|crate|_)$/.test(path)
/** Whether it can be used without the calls and variables of a function. */
const standsAlone = (e: Expr): boolean => !/"k":"(?:call|local|self|closure)"/.test(JSON.stringify(e))

/** Reads the body of a function. */
export class Body {
  /** Lines before the text that is being read, for what was written in a macro. */
  shift = 0
  /** What names stand for: a variable, or the path of something that is declared in a function. */
  private readonly scopes: Map<string, number | string>[] = [new Map()]
  /** How deep the code is that may be skipped. */
  private branch = 0
  private readonly depthOf = new Map<number, number>()
  private closures = 0
  /** The parameters of a closure, until it is known what call it is an argument of. */
  private readonly parameters = new Map<Expr, number[]>()

  constructor(
    private readonly file: Extractor,
    private readonly name: string,
    private readonly around?: Body,
    private readonly f: FunctionData = { name, line: 0, start: 0, endLine: 0, hasBody: true, params: [], locals: [], calls: [], returns: [] },
    shift = around?.shift ?? 0,
  ) {
    this.shift = shift
  }

  read(params: (Node | null)[], body: Node | null): void {
    const { f } = this
    const patterns = params.map((p) => inner(p))
    f.params.forEach((type, i) => {
      const p = patterns[i]
      this.declare(p?.type === 'identifier' ? p.text : '', { type })
    })
    patterns.forEach((p, i) => p && p.type !== 'identifier' && this.bind(p, { k: 'local', i }))
    if (!body) return
    const last = this.value(body)
    if (last.k !== 'unknown') f.returns.push(last)
  }

  /** The value of a constant as far as it can be told. */
  constant(n: Node | null, isText: boolean): Pick<ItemData, 'value' | 'made'> {
    const value = this.value(n)
    if (value.k === 'unknown') return {}
    if (standsAlone(value)) return { value }
    return isText ? { made: { ...this.f, returns: [value] } } : {}
  }

  // --- names --------------------------------------------------------------------------------------------------

  private find(name: string): { in: Body; is: number | string } | undefined {
    for (const s of this.scopes.toReversed()) {
      const is = s.get(name)
      if (is !== undefined) return { in: this, is }
    }
    return this.around?.find(name)
  }

  /** The variable of this name. One of the function around becomes one of this function as well. */
  private variable(name: string): number | undefined {
    const found = this.find(name)
    if (typeof found?.is !== 'number') return undefined
    if (found.in === this) return found.is
    const type = found.in.f.locals[found.is]?.type
    const i = this.f.locals.push({ name, ...(type ? { type } : {}) }) - 1
    this.scopes[0]?.set(name, i)
    return i
  }

  /** A path that starts with something that is declared or brought in inside of a function. */
  rename(path: string): string {
    const end = path.indexOf('::')
    const found = this.find(end < 0 ? path : path.slice(0, end))
    return typeof found?.is === 'string' ? found.is + (end < 0 ? '' : path.slice(end)) : path
  }

  private declare(name: string, data: Omit<LocalData, 'name'>): number {
    const i = this.f.locals.push({ name, ...data }) - 1
    if (name) this.scopes.at(-1)?.set(name, i)
    this.depthOf.set(i, this.branch)
    return i
  }

  private scoped<T>(read: () => T): T {
    this.scopes.push(new Map())
    try {
      return read()
    } finally {
      this.scopes.pop()
    }
  }

  /** Code that may be skipped, or run more than once. */
  private branched<T>(read: () => T): T {
    this.branch++
    try {
      return this.scoped(read)
    } finally {
      this.branch--
    }
  }

  private readonly renamed = (path: string): string => this.rename(path)

  private assign(name: string, value: Expr): void {
    const was = this.variable(name)
    if (was === undefined) return
    const always = this.depthOf.get(was) === this.branch
    const type = this.f.locals[was]?.type
    const i = this.f.locals.push({ name, ...(type ? { type } : {}), init: always ? value : { k: 'either', of: [value, { k: 'local', i: was }] }, was }) - 1
    this.depthOf.set(i, this.depthOf.get(was) ?? 0)
    this.scopes.findLast((s) => s.has(name))?.set(name, i)
  }

  /** Text is added to a variable. */
  private add(on: Expr | undefined, text: Expr): void {
    let to = on
    // query.push("...").push_bind(id).push("...")
    while (to?.k === 'call' && this.f.calls[to.i]?.name.startsWith('push')) to = this.f.calls[to.i]?.on
    const local = to?.k === 'local' ? this.f.locals[to.i] : undefined
    if (local && text.k !== 'unknown') (local.more ??= []).push(text)
  }

  // --- patterns -------------------------------------------------------------------------------------------------

  private bind(pattern: Node | null, value: Expr, type?: LocalData['type']): void {
    const p = inner(pattern)
    if (!p) return
    switch (p.type) {
      case 'identifier':
        if (!/^[A-Z]/.test(p.text)) this.declare(p.text, { ...(type ? { type } : {}), ...(value.k === 'unknown' ? {} : { init: value }) })
        return
      case 'captured_pattern':
      case 'match_pattern':
        for (const k of kids(p)) if (k.id !== field(p, 'condition')?.id) this.bind(k, value)
        return
      case 'or_pattern':
        this.bind(kids(p)[0] ?? null, value)
        return
    }
    // Each variable takes something out of the same value.
    const parts = kids(p)
    let from = value
    if (type || !['local', 'self', 'unknown', 'elem'].includes(value.k)) from = { k: 'local', i: this.declare('', { ...(type ? { type } : {}), init: value }) }
    const name = this.rename(pathOf(field(p, 'type')))
    if (p.type === 'tuple_pattern') {
      for (const [k, i] of positions(p)) this.bind(k, { k: 'field', of: from, name: i })
    } else if (p.type === 'tuple_struct_pattern') {
      for (const [k, i] of positions(p)) if (k.id !== parts[0]?.id) this.bind(k, { k: 'part', of: from, name, at: i })
    } else if (p.type === 'struct_pattern') {
      for (const k of parts) {
        if (k.type !== 'field_pattern') continue
        const at = field(k, 'name')
        const own = field(k, 'pattern')
        const part: Expr = { k: 'part', of: from, name, at: at?.text ?? '' }
        if (own) this.bind(own, part)
        else if (at) this.declare(at.text, { init: part })
      }
    } else if (p.type === 'slice_pattern') for (const k of parts) this.bind(k, { k: 'elem', of: from })
  }

  // --- expressions ------------------------------------------------------------------------------------------------

  private readonly line = (n: Node): number => this.shift + n.startPosition.row + 1
  private readonly values = (list: Node[]): Expr[] => list.map((n) => this.value(n))

  private either(of: Expr[]): Expr {
    const known = of.filter((e) => e.k !== 'unknown')
    return known.length > 1 ? { k: 'either', of: known } : (known[0] ?? UNKNOWN)
  }

  private value(n: Node | null): Expr {
    if (!n || SILENT.has(n.type)) return UNKNOWN
    const literal = LITERALS[n.type]
    if (literal) return literal
    const first = (): Node | null => kids(n)[0] ?? null
    switch (n.type) {
      case 'self':
        return { k: 'self' }
      case 'identifier':
      case 'scoped_identifier':
      case 'generic_function':
        return this.path(n)
      case 'string_literal':
      case 'raw_string_literal':
        return { k: 'text', text: textOf(n) }
      case 'parenthesized_expression':
      case 'await_expression':
      case 'unary_expression':
        return this.value(first())
      case 'reference_expression':
        return this.value(field(n, 'value'))
      case 'try_expression': {
        const of = this.value(first())
        return of.k === 'unknown' ? of : { k: 'try', of }
      }
      case 'field_expression':
        return { k: 'field', of: this.value(field(n, 'value')), name: field(n, 'field')?.text ?? '' }
      case 'index_expression': {
        const [on, at] = kids(n)
        const of = this.value(on ?? null)
        this.value(at ?? null)
        return at?.type === 'range_expression' ? of : { k: 'elem', of }
      }
      case 'range_expression':
        this.values(kids(n))
        return { k: 'list', of: ofType('i32') }
      case 'tuple_expression':
        return { k: 'tuple', of: this.values(kids(n)) }
      case 'array_expression':
        return this.list(this.values(kids(n)))
      case 'struct_expression':
        return this.struct(n)
      case 'type_cast_expression':
        this.value(field(n, 'value'))
        return this.typed(field(n, 'type'))
      case 'binary_expression':
        return this.binary(n)
      case 'assignment_expression':
        return this.assignment(n)
      case 'compound_assignment_expr': {
        const on = this.value(field(n, 'left'))
        this.add(on, this.value(field(n, 'right')))
        return UNKNOWN
      }
      case 'let_condition':
        this.bind(field(n, 'pattern'), this.value(field(n, 'value')))
        return UNKNOWN
      case 'let_declaration': {
        const init = this.value(field(n, 'value'))
        const other = field(n, 'alternative')
        if (other) this.branched(() => this.value(other))
        this.bind(field(n, 'pattern'), init, typeOf(field(n, 'type'), this.renamed))
        return UNKNOWN
      }
      case 'return_expression':
        this.f.returns.push(this.value(first()))
        return UNKNOWN
      case 'if_expression':
        return this.scoped(() => {
          this.value(field(n, 'condition'))
          return this.either([this.branched(() => this.value(field(n, 'consequence'))), this.branched(() => this.value(kids(field(n, 'alternative'))[0] ?? null))])
        })
      case 'match_expression':
        return this.match(n)
      case 'for_expression': {
        const of = this.value(field(n, 'value'))
        this.branched(() => {
          this.bind(field(n, 'pattern'), { k: 'elem', of })
          this.value(field(n, 'body'))
        })
        return UNKNOWN
      }
      case 'while_expression':
        this.branched(() => {
          this.value(field(n, 'condition'))
          this.value(field(n, 'body'))
        })
        return UNKNOWN
      case 'loop_expression':
        this.branched(() => this.value(field(n, 'body')))
        return UNKNOWN
      case 'block':
        return this.scoped(() => this.block(kids(n)))
      case 'async_block':
      case 'unsafe_block':
      case 'const_block':
        return this.value(kids(n).find((k) => k.type === 'block') ?? null)
      case 'expression_statement': {
        const value = this.value(first())
        return n.lastChild?.type === ';' ? UNKNOWN : value
      }
      case 'closure_expression':
        return this.closure(n)
      case 'call_expression':
        return this.call(n)
      case 'macro_invocation':
        return this.macro(n)
      default:
        this.values(kids(n))
        return UNKNOWN
    }
  }

  private struct(n: Node): Expr {
    const of = kids(field(n, 'body')).map((k) => this.value(field(k, 'value') ?? kids(k)[0] ?? null)).filter((e) => e.k === 'self' || e.k === 'local' || e.k === 'call')
    const is = this.typed(field(n, 'name'))
    return is.k === 'type' && of.length ? { ...is, of } : is
  }

  private typed(n: Node | null): Expr {
    const type = typeOf(n, this.renamed)
    return type ? { k: 'type', type } : UNKNOWN
  }

  private list(of: Expr[]): Expr {
    const first = of.find((e) => e.k !== 'unknown')
    const more = of.slice(0, MAX_LIST).filter((e) => e !== first && (isText(e) || (e.k === 'tuple' && e.of.some(isText))))
    return { k: 'list', ...(first ? { of: first } : {}), ...(more.length ? { more } : {}) }
  }

  private path(n: Node): Expr {
    if (n.type === 'identifier') {
      const i = this.variable(n.text)
      if (i !== undefined) return { k: 'local', i }
    }
    const path = this.rename(pathOf(n))
    if (!isFunctionName(path)) return { k: 'path', path }
    return this.note({ name: path.slice(path.lastIndexOf(':') + 1), path, ref: true, args: [], line: this.line(n), ...this.typeArguments(n) })
  }

  private typeArguments(n: Node): Pick<CallData, 'types'> {
    const types = kids(field(n, 'type_arguments')).flatMap((k) => (k.type === 'lifetime' ? [] : (typeOf(k, this.renamed) ?? { name: '_' })))
    return types.length ? { types } : {}
  }

  private note(call: CallData): Expr {
    const i = this.f.calls.push(call) - 1
    for (const [arg, a] of call.args.entries()) {
      for (const [at, param] of (this.parameters.get(a) ?? []).entries()) {
        const local = this.f.locals[param]
        if (local && !local.type) local.init = { k: 'given', call: i, arg, at }
      }
    }
    return { k: 'call', i }
  }

  private binary(n: Node): Expr {
    const of = [this.value(field(n, 'left')), this.value(field(n, 'right'))]
    const operator = field(n, 'operator')?.type ?? ''
    if (/^(?:&&|\|\||[<>=!]=?|==)$/.test(operator)) return ofType('bool')
    if (operator === '|') return this.either(of)
    return operator === '+' ? { k: 'join', of } : (of[0] ?? UNKNOWN)
  }

  private assignment(n: Node): Expr {
    const left = field(n, 'left')
    const value = this.value(field(n, 'right'))
    if (left?.type === 'identifier') this.assign(left.text, value)
    else this.value(left)
    return UNKNOWN
  }

  private match(n: Node): Expr {
    const of = this.value(field(n, 'value'))
    const arms = kids(field(n, 'body')).filter((a) => a.type === 'match_arm')
    return this.either(
      arms.map((a) =>
        this.branched(() => {
          const pattern = field(a, 'pattern')
          this.bind(pattern, of)
          this.value(field(pattern, 'condition'))
          return this.value(field(a, 'value'))
        }),
      ),
    )
  }

  private block(nodes: Node[]): Expr {
    // What is declared in a block is known in all of it.
    const prefix = this.name ? `${this.name}::` : ''
    for (const n of nodes) {
      if (n.type === 'use_declaration') readUse(field(n, 'argument'), '', (alias, path) => this.scopes.at(-1)?.set(alias, path), (this.f.globs ??= []))
      else if (isItem(n) && n.type !== 'impl_item' && n.type !== 'mod_item') {
        const name = field(n, 'name')?.text ?? ''
        this.scopes.at(-1)?.set(name, `self::${prefix}${name}`)
      }
    }
    let attributes: Node[] = []
    let last: Expr = UNKNOWN
    // #[cfg(feature = "a")] { a() } #[cfg(not(feature = "a"))] { b() }
    const optional: Expr[] = []
    for (const n of nodes) {
      if (n.type === 'attribute_item') {
        attributes.push(n)
        continue
      }
      if (isItem(n)) {
        if (n.type !== 'use_declaration' && n.type !== 'mod_item') this.file.item(n, attributes, { prefix, body: this })
        last = UNKNOWN
      } else {
        last = this.value(n)
        if (attributes.some((a) => /^#\[\s*cfg\b/.test(a.text))) optional.push(last)
      }
      attributes = []
    }
    return this.either([...new Set([...optional, last])])
  }

  private closure(n: Node): Expr {
    return this.branched(() => {
      const params = kids(field(n, 'parameters')).map((p) => {
        const pattern = inner(p.type === 'parameter' ? field(p, 'pattern') : p)
        const type = p.type === 'parameter' ? typeOf(field(p, 'type'), this.renamed) : undefined
        const i = this.declare(pattern?.type === 'identifier' ? pattern.text : '', type ? { type } : {})
        if (pattern?.type !== 'identifier') this.bind(pattern, { k: 'local', i })
        return i
      })
      const [from, returns] = [this.f.calls.length, this.f.returns.length]
      const last = this.value(field(n, 'body'))
      const value = this.either([last, ...this.f.returns.splice(returns)])
      const closure: Expr = { k: 'closure', value, from, to: this.f.calls.length, line: this.line(n) }
      this.parameters.set(closure, params)
      return closure
    })
  }

  /** A closure that handles requests is run like a function, and not where it is written. */
  private handler(n: Node): Expr {
    const name = `${this.name}::{closure${this.closures++ ? `#${this.closures}` : ''}}`
    const params = kids(field(n, 'parameters'))
    const f: FunctionData = {
      name,
      line: this.line(n),
      start: this.line(n),
      endLine: this.shift + n.endPosition.row + 1,
      hasBody: true,
      ...(this.f.globs ? { globs: this.f.globs } : {}),
      params: params.map((p) => typeOf(field(p, 'type'), this.renamed) ?? { name: '_' }),
      locals: [],
      calls: [],
      returns: [],
    }
    new Body(this.file, name, this, f).read(
      params.map((p) => (p.type === 'parameter' ? field(p, 'pattern') : p)),
      field(n, 'body'),
    )
    this.file.here.functions.push(f)
    return this.note({ name, path: `self::${name}`, ref: true, args: [], line: f.line })
  }

  private args(nodes: Node[], name: string, on?: Expr): Expr[] {
    const isRoute = name === 'fallback' || takesHandler({ name, ...(on ? { on } : {}) }, this.f)
    return nodes.map((a) => (isRoute && a.type === 'closure_expression' ? this.handler(a) : this.value(a)))
  }

  private call(n: Node): Expr {
    const fn = field(n, 'function')
    const callee = fn?.type === 'generic_function' ? field(fn, 'function') : fn
    const types = fn?.type === 'generic_function' ? this.typeArguments(fn) : {}
    const given = kids(field(n, 'arguments')).filter((a) => a.type !== 'attribute_item')
    if (callee?.type === 'field_expression') {
      const on = this.value(field(callee, 'value'))
      const at = field(callee, 'field')
      const name = at?.text ?? ''
      const args = this.args(given, name, on)
      if (/^(?:push_str|push|extend|extend_from_slice)$/.test(name)) this.add(on, args[0] ?? UNKNOWN)
      return this.note({ name, on, args, line: this.line(at ?? n), ...types })
    }
    if (callee && (callee.type === 'identifier' || callee.type === 'scoped_identifier')) {
      const i = callee.type === 'identifier' ? this.variable(callee.text) : undefined
      if (i === undefined) {
        const path = this.rename(pathOf(callee))
        const name = path.slice(path.lastIndexOf(':') + 1)
        return this.note({ name, path, args: this.args(given, name), line: this.line(callee), ...types })
      }
      const args = this.values(given)
      const init = this.f.locals[i]?.init
      if (init?.k !== 'closure') return UNKNOWN
      // let names = |sql| query(sql).fetch_all(db); names("select ...")
      for (const [at, param] of (this.parameters.get(init) ?? []).entries()) {
        const local = this.f.locals[param]
        const arg = args[at]
        if (local && arg && arg.k !== 'unknown') local.init = local.init ? { k: 'either', of: [...(local.init.k === 'either' ? local.init.of : [local.init]), arg] } : arg
      }
      return init.value
    }
    const on = this.value(callee)
    this.values(given)
    return on.k === 'closure' ? on.value : UNKNOWN
  }

  // --- macros --------------------------------------------------------------------------------------------------------

  private macro(n: Node): Expr {
    const path = this.rename(pathOf(field(n, 'macro')))
    const name = path.slice(path.lastIndexOf(':') + 1)
    const tree = kids(n).find((k) => k.type === 'token_tree')
    const text = tree?.text.slice(1, -1) ?? ''
    const isQuery = /^(?:query|migrate$)/.test(name)
    const matters = isQuery || FORMATS.test(name) || /^(?:vec|include_str|join|try_join|bail|ensure|matches|routes|alias)$/.test(name)
    const line = this.line(n)
    // Most of them write to the log, where only calls count.
    if (!tree || (!matters && !/[({[]/.test(text))) return UNKNOWN
    return this.inMacro(tree, asArguments(name, text), (nodes) => {
      if (!nodes) return isQuery ? this.note({ name, path, args: [], line, macro: true }) : UNKNOWN
      if (name === 'alias') {
        const of = readAliases(text).map((a): Expr => ({ k: 'path', path: `${this.rename(a.table)}::table` }))
        return of.length > 1 ? { k: 'tuple', of } : (of[0] ?? UNKNOWN)
      }
      if (name === 'matches') return this.value(nodes[0] ?? null) && ofType('bool')
      if (name === 'include_str') return nodes[0] ? { k: 'file', path: textOf(nodes[0]) } : UNKNOWN
      if (FORMATS.test(name)) return this.format(name, nodes)
      if (isQuery) {
        const type = TYPE_FIRST.test(name) ? typeOf(nodes.shift() ?? null, this.renamed) : undefined
        return this.note({ name, path, args: this.values(nodes), line, macro: true, ...(type ? { types: [type] } : {}) })
      }
      const of = this.values(nodes)
      // utoipa_axum::routes!(list, create)
      if (name === 'routes') return this.note({ name, path, args: of, line, macro: true })
      if (name === 'vec') return this.list(of)
      if (name === 'join') return { k: 'tuple', of }
      if (name === 'try_join') return { k: 'tuple', of: of.map((e): Expr => ({ k: 'try', of: e })) }
      return UNKNOWN
    })
  }

  /** Reads what is written in a macro as arguments, or else as statements, or not at all. */
  private inMacro(tree: Node, text: string, read: (args: Node[] | undefined) => Expr): Expr {
    const outer = this.shift
    const under = <T>(source: string, then: (body: Node) => T): T | undefined => {
      this.shift = outer + tree.startPosition.row
      try {
        return parse(this.file.parser, source, (root) => {
          const body = field(kids(root)[0] ?? null, 'body')
          return body && !root.hasError ? then(body) : undefined
        })
      } finally {
        this.shift = outer
      }
    }
    return (
      under(`fn m() { m(${text}\n) }`, (body) => read(kids(field(kids(body)[0] ?? null, 'arguments')))) ??
      under(`fn m() {${tree.text.slice(1, -1)}\n}`, (body) => this.branched(() => this.block(kids(body))) && read(undefined)) ??
      read(undefined)
    )
  }

  /** Text with values put in: "{}" takes the next one, "{name}" a variable. */
  private format(name: string, nodes: Node[]): Expr {
    const target = name.startsWith('write') ? this.value(nodes.shift() ?? null) : undefined
    if (name.startsWith('concat')) return { k: 'join', of: this.values(nodes) }
    const [template, ...rest] = nodes
    const named = new Map<string, Expr>()
    const values: Expr[] = []
    for (const a of rest) {
      const key = a.type === 'assignment_expression' ? field(a, 'left')?.text : undefined
      if (key) named.set(key, this.value(field(a, 'right')))
      else values.push(this.value(a))
    }
    const text = template ? this.value(template) : UNKNOWN
    // format!(include_str!("orders.sql"), order)
    if (text.k === 'file') return text
    if (text.k !== 'text') return target ? UNKNOWN : ofType('String')
    let next = 0
    const of: Expr[] = []
    for (const part of text.text.split(/(\{\{|\}\}|\{[^{}]*\})/)) {
      const at = /^\{([^{}:]*)[^{}]*\}$/.exec(part)
      if (!at) {
        if (part) of.push({ k: 'text', text: part === '{{' ? '{' : part === '}}' ? '}' : part })
        continue
      }
      const key = (at[1] ?? '').trim()
      const i = this.variable(key)
      const value = !key ? values[next++] : /^\d+$/.test(key) ? values[Number(key)] : (named.get(key) ?? (i !== undefined ? { k: 'local' as const, i } : { k: 'path' as const, path: this.rename(key) }))
      of.push(value && value.k !== 'unknown' ? value : { k: 'text', text: `\${${key || 'value'}}` })
    }
    const joined: Expr = of.length === 1 && isText(of[0]) ? (of[0] as Expr) : { k: 'join', of }
    if (target) this.add(target, joined)
    return target ? UNKNOWN : joined
  }
}

/** The pattern itself, without "mut", "ref" and "&". */
function inner(p: Node | null): Node | null {
  let at = p
  while (at && ['mut_pattern', 'ref_pattern', 'reference_pattern'].includes(at.type)) at = kids(at).findLast((k) => k.type !== 'mutable_specifier') ?? null
  return at
}

/** The parts of a tuple with their places, up to "..". What is left out as "_" is no node of its own. */
function positions(p: Node): [Node, string][] {
  const out: [Node, string][] = []
  let at = 0
  for (const c of p.children) {
    if (c?.type === 'remaining_field_pattern') break
    if (c?.type === ',') at++
    else if (c?.isNamed) out.push([c, String(at)])
  }
  return out
}

/** What a string literal stands for. */
function textOf(n: Node): string {
  if (n.type === 'raw_string_literal') return kids(n).map((k) => k.text).join('')
  let out = ''
  let skips = false
  for (const k of n.namedChildren) {
    if (!k) continue
    if (k.type === 'escape_sequence') {
      const code = k.text[1] ?? ''
      // A backslash at the end of a line leaves out all space up to the next word.
      skips = code === '\n' || code === '\r'
      const number = /^\\(?:x|u\{)([0-9a-fA-F_]+)/.exec(k.text)?.[1]
      if (!skips) out += number ? String.fromCodePoint(Math.min(parseInt(number.replaceAll('_', ''), 16), 0x10ffff)) : (ESCAPES[code] ?? code)
    } else {
      out += skips ? k.text.trimStart() : k.text
      skips = false
    }
  }
  return out
}
