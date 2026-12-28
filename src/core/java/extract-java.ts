import type { Node, Parser } from 'web-tree-sitter'
import type {
  AnnotationData,
  CallData,
  ClassData,
  ClassKind,
  Expr,
  InPlace,
  JavaFileData,
  LocalData,
  MethodData,
  ParamData,
} from './model'
import { ALTERNATIVE, CONFIGURED } from '../sql-tables'

/** Without a prototype: looking up a Java name such as "toString" must not find a method of Object. */
const nameTable = <T = string>(): Record<string, T> => Object.create(null) as Record<string, T>

export const CLASS_KIND: Record<string, ClassKind> = {
  class_declaration: 'class',
  interface_declaration: 'interface',
  record_declaration: 'record',
  enum_declaration: 'enum',
  annotation_type_declaration: 'annotation',
}
const LITERAL_TYPE: Record<string, string> = {
  string_literal: 'String',
  character_literal: 'char',
  true: 'boolean',
  false: 'boolean',
  decimal_floating_point_literal: 'double',
  hex_floating_point_literal: 'double',
}
const SCOPES = new Set([
  'block',
  'for_statement',
  'enhanced_for_statement',
  'try_with_resources_statement',
  'catch_clause',
  'lambda_expression',
  'switch_block_statement_group',
  'switch_rule',
  'class_body',
  'method_declaration',
])
/** What the value of a constant can be written as, as far as it is followed. */
const CONSTANT_VALUE = new Set(['string_literal', 'binary_expression', 'identifier', 'field_access'])
const RELATIONS = new Set(['OneToMany', 'OneToOne', 'ManyToOne', 'ManyToMany', 'ElementCollection'])
const UNKNOWN: Expr = { k: 'unknown' }
/** Methods of JdbcTemplate, JdbcClient and EntityManager whose first argument is SQL. */
const SQL_CALLS = new Set([
  'query', 'queryForObject', 'queryForList', 'queryForMap', 'queryForRowSet', 'queryForStream', 'update', 'batchUpdate', 'execute', 'sql', 'createQuery', 'createNativeQuery',
])
/** Methods of HTTP clients and messaging templates that send something: what the first argument says is kept. */
const SENDING = /^(?:(?:get|post|patch)For(?:Object|Entity|Location)|headForHeaders|optionsForAllow|exchange|execute|put|delete|uri|newCall|send\w*|(?:sync|async)Send\w*|convert\w*Send\w*)$/
/** These names mean many other things as well. */
const VAGUE = new Set(['put', 'delete', 'execute'])
/** Calls that set up a schedule, a queue or an exchange: what the first argument says is kept. */
const SETTING_UP = /^(?:cronSchedule\w*|setCronExpression|withIntervalIn\w+|with|durable|nonDurable|(?:topic|direct|fanout|headers)Exchange)$/
const NAMED_TYPES = /^(?:Queue|(?:Topic|Direct|Fanout|Headers|Custom)Exchange)$/
const URL_LIKE = /ur[il]|https?:|\/[\w{$]|host|endpoint/i
/** Types of variables that hold an address or a request. */
const URL_TYPES = new Set(['URI', 'URL', 'UriComponents', 'UriComponentsBuilder', 'UriBuilder'])
const REQUEST_TYPES = /^(?:Http(?:Get|Post|Put|Delete|Patch|Head|Request(?:\.Builder)?|UriRequest(?:Base)?|RequestBase)|Request(?:\.Builder)?|(?:RequestEntity|ProducerRecord)\b.*|var)$/
const STRING_TYPES = new Set(['String', 'var', 'StringBuilder', 'StringBuffer'])
/** Text put together from more than this is not SQL that could be told apart. */
const MAX_TEXT = 50_000

export const kids = (n: Node): Node[] => n.namedChildren.filter((c): c is Node => c !== null)
export const lineOf = (n: Node): number => n.startPosition.row + 1
export const isComment = (n: Node): boolean => n.type === 'line_comment' || n.type === 'block_comment'

/** Hands the syntax tree of a source to `read`, which must not keep any of its nodes. */
export function parseJava<T>(parser: Parser, source: string, read: (root: Node) => T): T {
  const tree = parser.parse(source)
  if (!tree) throw new Error('parser returned no tree')
  try {
    return read(tree.rootNode)
  } finally {
    tree.delete()
  }
}

export const extractJava = (parser: Parser, file: string, source: string): JavaFileData => parseJava(parser, source, (root) => extractFile(root, file))

export function extractFile(root: Node, file: string): JavaFileData {
  const data: JavaFileData = { file, pkg: '', imports: nameTable(), stars: [], statics: nameTable(), staticStars: [], classes: [] }
  const top = kids(root)
  for (const n of top) {
    if (n.type === 'package_declaration') data.pkg = kids(n).find((c) => c.type.endsWith('identifier'))?.text ?? ''
    else if (n.type === 'import_declaration') addImport(n, data)
  }
  for (const n of top) declareClass(n, undefined, data)
  if (root.hasError) data.syntaxErrorLine = firstError(root)
  return data
}

function firstError(n: Node): number {
  for (const c of n.children) {
    if (!c) continue
    if (c.isError || c.isMissing) return lineOf(c)
    if (c.hasError) return firstError(c)
  }
  return lineOf(n)
}

function addImport(n: Node, data: JavaFileData): void {
  const id = kids(n).find((c) => c.type.endsWith('identifier'))?.text.replace(/\s+/g, '')
  if (!id) return
  const isStatic = n.children.some((c) => c?.type === 'static')
  const star = kids(n).some((c) => c.type === 'asterisk')
  const dot = id.lastIndexOf('.')
  if (star) (isStatic ? data.staticStars : data.stars).push(id)
  else if (isStatic) data.statics[id.slice(dot + 1)] = id.slice(0, dot)
  else data.imports[id.slice(dot + 1)] = id
}

function annotationValues(v: Node): string[] {
  return v.type === 'element_value_array_initializer' ? kids(v).filter((c) => !isComment(c)).map((c) => c.text) : [v.text]
}

export const isAnnotation = (n: Node): boolean => n.type === 'annotation' || n.type === 'marker_annotation'
export const annotationName = (a: Node): string => a.childForFieldName('name')?.text.split('.').pop() ?? ''

/** The annotations inside a container such as @Schedules({@Scheduled(...), @Scheduled(...)}). */
function repeated(a: Node): Node[] {
  const list = a.childForFieldName('arguments')
  const first = list ? kids(list).find((v) => !isComment(v)) : undefined
  const value = first?.type === 'element_value_pair' ? first.childForFieldName('value') : first
  const inner = value?.type === 'element_value_array_initializer' ? kids(value) : value ? [value] : []
  const name = annotationName(a)
  return inner.filter((n) => isAnnotation(n) && (name === `${annotationName(n)}s` || (name === 'Schedules' && annotationName(n) === 'Scheduled')))
}

function annotationsOf(node: Node): AnnotationData[] {
  const mods = kids(node).find((c) => c.type === 'modifiers')
  if (!mods) return []
  const out: AnnotationData[] = []
  for (const a of kids(mods).filter(isAnnotation).flatMap((w) => [w, ...repeated(w)])) {
    const args = nameTable<string[]>()
    const list = a.childForFieldName('arguments')
    for (const v of list ? kids(list) : []) {
      if (isComment(v)) continue
      if (v.type === 'element_value_pair') {
        const key = v.childForFieldName('key')
        const value = v.childForFieldName('value')
        if (key && value) args[key.text] = annotationValues(value)
      } else args.value = annotationValues(v)
    }
    out.push({ name: annotationName(a), args, line: lineOf(a) })
  }
  return out
}

const INJECTS = new Set(['Autowired', 'Inject', 'Resource', 'Qualifier', 'Named'])

/** The name in @Qualifier("x"), @Named("x") or @Resource(name = "x"). */
const beanName = (annotations: AnnotationData[]): { bean?: string } => {
  const bean = annotations.map((a) => (a.name === 'Resource' ? a.args.name : a.name === 'Qualifier' || a.name === 'Named' ? a.args.value : undefined)?.[0]).find((n) => n)
  return bean ? { bean } : {}
}

/** What Spring puts there from the configuration: @Value("${shop.url}"). */
const valueOf = (annotations: AnnotationData[]): string | undefined => annotations.find((a) => a.name === 'Value')?.args.value?.[0]

const hasModifier = (node: Node, word: string): boolean =>
  kids(node).find((c) => c.type === 'modifiers')?.children.some((c) => c?.type === word) ?? false

function typeParamsOf(node: Node): string[] {
  const list = kids(node).find((c) => c.type === 'type_parameters')
  if (!list) return []
  return kids(list).flatMap((p) => kids(p).find((c) => c.type.endsWith('identifier'))?.text ?? [])
}

const isFunction = (n: Node | null | undefined): boolean => n?.type === 'lambda_expression' || n?.type === 'method_reference'
const argumentsOf = (n: Node): Node[] => {
  const list = n.childForFieldName('arguments')
  return list ? kids(list).filter((a) => !isComment(a)) : []
}

/** Notes what is implemented on the spot by `value`, which goes into something of the type `type`. */
function noteInPlace(value: Node | null | undefined, type: string, out: InPlace): void {
  if (isFunction(value)) {
    if (type && type !== 'var') out.types.push(type)
  } else if (value?.type === 'object_creation_expression') {
    const made = value.childForFieldName('type')?.text ?? ''
    if (kids(value).some((c) => c.type === 'class_body')) out.types.push(made)
    noteGiven(value, made, out)
  }
}

function noteGiven(call: Node, type: string, out: InPlace): void {
  const args = argumentsOf(call)
  args.forEach((a, pos) => {
    if (isFunction(a)) out.given.push([type, args.length, pos])
  })
}

const orNothing = (inPlace: InPlace): { inPlace?: InPlace } => (inPlace.types.length || inPlace.given.length ? { inPlace } : {})

/** <T extends Order & Named>: Order. */
function boundsOf(node: Node): { bounds?: Record<string, string> } {
  const bounds = nameTable()
  const list = kids(node).find((c) => c.type === 'type_parameters')
  for (const p of list ? kids(list) : []) {
    const name = kids(p).find((c) => c.type.endsWith('identifier'))?.text
    const [first] = kids(p).find((c) => c.type === 'type_bound')?.namedChildren ?? []
    if (name && first) bounds[name] = first.text
  }
  return Object.keys(bounds).length ? { bounds } : {}
}

/** Declared type of a variable, including array dimensions written after the name. */
const declaredType = (type: Node | null, declarator: Node): string =>
  (type?.text ?? '') + (declarator.childForFieldName('dimensions')?.text.replace(/\s+/g, '') ?? '')

function declareClass(n: Node, outer: string | undefined, data: JavaFileData): void {
  const kind = CLASS_KIND[n.type]
  const name = n.childForFieldName('name')?.text
  if (!kind || !name) return
  const fqn = outer ? `${outer}.${name}` : data.pkg ? `${data.pkg}.${name}` : name
  const cls: ClassData = {
    fqn,
    name,
    kind,
    ...(outer ? { outer } : {}),
    abstract: hasModifier(n, 'abstract'),
    line: lineOf(n.childForFieldName('name') ?? n),
    typeParams: typeParamsOf(n),
    ...boundsOf(n),
    annotations: annotationsOf(n),
    interfaces: [],
    fields: {},
    constants: nameTable(),
    methods: [],
  }
  data.classes.push(cls)
  const superclass = n.childForFieldName('superclass')
  if (superclass) cls.superclass = kids(superclass)[0]?.text
  for (const c of kids(n)) {
    if (c.type !== 'super_interfaces' && c.type !== 'extends_interfaces') continue
    for (const list of kids(c)) cls.interfaces.push(...kids(list).map((t) => t.text))
  }
  // record components
  for (const p of paramsOf(n.childForFieldName('parameters'))) {
    cls.fields[p.name] = p.type
    if (p.value) (cls.values ??= nameTable())[p.name] = p.value
  }
  const body = n.childForFieldName('body')
  const relate = (m: Node, annotations: AnnotationData[], name: string, type: string): void => {
    const kind = annotations.find((a) => RELATIONS.has(a.name))?.name
    if (kind) (cls.relations ??= []).push({ kind, name, type, annotations, line: lineOf(m) })
  }
  const inPlace: InPlace = { types: [], given: [] }
  const members = (body ? kids(body) : []).flatMap((m) => (m.type === 'enum_body_declarations' ? kids(m) : [m]))
  for (const m of members) {
    if (m.type === 'enum_constant') {
      const constant = m.childForFieldName('name')?.text
      if (constant) cls.fields[constant] = name
      noteGiven(m, name, inPlace)
    } else if (m.type === 'field_declaration' || m.type === 'constant_declaration') {
      const annotations = annotationsOf(m)
      const asks = annotations.filter((a) => INJECTS.has(a.name))
      for (const d of kids(m)) {
        const field = d.type === 'variable_declarator' ? d.childForFieldName('name')?.text : undefined
        if (!field) continue
        const type = declaredType(m.childForFieldName('type'), d)
        cls.fields[field] = type
        if (asks.length) (cls.injected ??= nameTable())[field] = { ...beanName(asks), ...(asks.some((a) => a.name === 'Resource') ? { resource: true } : {}) }
        const configured = valueOf(annotations)
        if (configured) (cls.values ??= nameTable())[field] = configured
        relate(m, annotations, field, type)
        const value = d.childForFieldName('value')
        noteInPlace(value, type, inPlace)
        if (value && type === 'String' && (m.type === 'constant_declaration' || hasModifier(m, 'final')) && CONSTANT_VALUE.has(value.type)) cls.constants[field] = value.text
      }
    } else if (['method_declaration', 'constructor_declaration', 'annotation_type_element_declaration'].includes(m.type)) {
      const method = extractMethod(m)
      cls.methods.push(method)
      // The constructor puts it into the field of that name.
      if (method.name === '<init>') for (const p of method.params) if (p.value) (cls.values ??= nameTable())[p.name] ??= p.value
      const property = /^get([A-Z].*)$/.exec(method.name)?.[1]
      if (property && method.annotations.some((a) => RELATIONS.has(a.name))) relate(m, method.annotations, property.charAt(0).toLowerCase() + property.slice(1), method.ret)
    } else if (m.type === 'compact_constructor_declaration') {
      cls.methods.push(extractMethod(m))
    } else declareClass(m, fqn, data)
  }
  Object.assign(cls, orNothing(inPlace))
}

export function paramsOf(list: Node | null): ParamData[] {
  const out: ParamData[] = []
  for (const p of list ? kids(list) : []) {
    if (p.type === 'spread_parameter') {
      const type = kids(p).find((c) => c.type !== 'modifiers' && c.type !== 'variable_declarator')
      const name = kids(p).find((c) => c.type === 'variable_declarator')?.childForFieldName('name')
      if (name) out.push({ name: name.text, type: `${type?.text ?? ''}[]`, varargs: true, annotations: annotationsOf(p).map((a) => a.name) })
    } else if (p.type === 'formal_parameter') {
      const name = p.childForFieldName('name')
      const annotations = annotationsOf(p)
      if (name) out.push({ name: name.text, type: declaredType(p.childForFieldName('type'), p), annotations: annotations.map((a) => a.name), ...beanName(annotations), ...(valueOf(annotations) ? { value: valueOf(annotations) as string } : {}) })
    }
  }
  return out
}

function extractMethod(m: Node): MethodData {
  const name = m.childForFieldName('name')
  const body = m.childForFieldName('body')
  const params = paramsOf(m.childForFieldName('parameters'))
  const ret = m.childForFieldName('type')?.text ?? ''
  const { inPlace, ...inside } = new BodyExtractor(params, ret).run(body)
  return {
    name: m.type.includes('constructor') ? '<init>' : (name?.text ?? ''),
    params,
    typeParams: typeParamsOf(m),
    ...boundsOf(m),
    ret,
    annotations: annotationsOf(m),
    line: lineOf(name ?? m),
    start: lineOf(m),
    endLine: m.endPosition.row + 1,
    hasBody: body !== null,
    ...(hasModifier(m, 'private') || hasModifier(m, 'static') ? { fixed: true } : {}),
    ...inside,
    ...orNothing(inPlace),
  }
}

/** Collects call sites and variables of one method body, resolving names to the variable in scope. */
class BodyExtractor {
  private readonly calls: CallData[] = []
  private readonly locals: LocalData[]
  private readonly scopes: Map<string, number>[]
  /** What a variable holds, as the source of an expression: by its index. */
  private readonly texts = new Map<number, string>()
  /** Requests that variables hold, by their index. */
  private readonly requests = new Map<number, NonNullable<CallData['to']>>()
  private readonly inPlace: InPlace = { types: [], given: [] }
  /** Of the method, or of the lambda or anonymous class around the current node. */
  private returns: Expr[] = []

  /** `ret` is what the method returns, which changes inside a lambda or an anonymous class. */
  constructor(params: ParamData[], private ret: string) {
    this.locals = params.map(({ name, type }) => ({ name, type }))
    this.scopes = [new Map(params.map((p, i) => [p.name, i]))]
    params.forEach((p, i) => p.value && this.texts.set(i, p.value.replaceAll('${', CONFIGURED)))
  }

  run(body: Node | null): Pick<MethodData, 'calls' | 'locals' | 'returns'> & { inPlace: InPlace } {
    if (body) this.visit(body)
    return { calls: this.calls, locals: this.locals, ...(this.returns.length ? { returns: this.returns } : {}), inPlace: this.inPlace }
  }

  /** Reads a body that has return statements of its own, and gives what the first of them returns. */
  private returning(ret: string, read: () => Expr): { body: Expr; returned: Expr | undefined } {
    const outer = [this.ret, this.returns] as const
    this.ret = ret
    this.returns = []
    try {
      return { body: read(), returned: this.returns[0] }
    } finally {
      ;[this.ret, this.returns] = outer
    }
  }

  private declare(local: LocalData): void {
    this.scopes.at(-1)?.set(local.name, this.locals.push(local) - 1)
  }

  private lookup(name: string): Expr {
    for (let i = this.scopes.length - 1; i >= 0; i--) {
      const at = this.scopes[i]?.get(name)
      if (at !== undefined) return { k: 'local', i: at }
    }
    return { k: 'name', name }
  }

  /** Source of a text with local variables replaced; what is not known becomes "${...}" in the text. */
  private textOf(n: Node | null | undefined): string {
    switch (n?.type) {
      case 'string_literal':
        return n.text
      case 'field_access':
        return n.text.replace(/\s+/g, '')
      case 'identifier': {
        const at = this.lookup(n.text)
        return at.k === 'local' ? (this.texts.get(at.i) ?? `"\${${n.text}}"`) : n.text
      }
      case 'parenthesized_expression':
        return this.textOf(kids(n).find((c) => !isComment(c)))
      case 'binary_expression':
        return `${this.textOf(n.childForFieldName('left'))} + ${this.textOf(n.childForFieldName('right'))}`
      case 'ternary_expression':
        return `${this.textOf(n.childForFieldName('consequence'))} + "${ALTERNATIVE}" + ${this.textOf(n.childForFieldName('alternative'))}`
      case 'object_creation_expression':
      case 'method_invocation': {
        const first = kids(n.childForFieldName('arguments') ?? n).find((a) => !isComment(a))
        const name = n.childForFieldName('name')?.text
        if (n.type === 'object_creation_expression') return first && n.childForFieldName('type')?.text.startsWith('String') ? this.textOf(first) : '""'
        if (name === 'format' && n.childForFieldName('object')?.text === 'String') return this.textOf(first)
        if (name === 'append') return `${this.textOf(n.childForFieldName('object'))} + ${this.textOf(first)}`
        if (['toString', 'formatted', 'trim', 'strip', 'stripIndent'].includes(name ?? '')) return this.textOf(n.childForFieldName('object'))
      }
    }
    return '"${...}"'
  }

  /** The address in an expression, however it is put together. */
  private urlOf(n: Node | null | undefined): string {
    const first = n && kids(n.childForFieldName('arguments') ?? n).find((a) => !isComment(a))
    if (n?.type === 'lambda_expression') return this.urlOf(n.childForFieldName('body'))
    if (n?.type === 'object_creation_expression') return /^(?:java\.net\.)?UR[IL]$/.test(n.childForFieldName('type')?.text ?? '') ? this.urlOf(first) : this.textOf(n)
    if (n?.type !== 'method_invocation') return this.textOf(n)
    const name = n.childForFieldName('name')?.text ?? ''
    const obj = n.childForFieldName('object')
    // Of a class, or of the builder that a lambda is given.
    const start = obj?.type !== 'method_invocation' && !(obj?.type === 'identifier' && this.texts.has((this.lookup(obj.text) as { i?: number }).i ?? -1))
    const before = start ? '' : `${this.urlOf(obj)} + `
    if (/^(?:create|from\w+|path|toURI|toUri)$/.test(name) && first && n.childForFieldName('arguments')?.namedChildCount) return `${before}${this.urlOf(first)}`
    if (name === 'pathSegment') return [before.replace(/ \+ $/, ''), ...argumentsOf(n).map((a) => this.textOf(a))].filter(Boolean).join(' + "/" + ')
    return start || name === 'append' || name === 'concat' ? this.textOf(n) : this.urlOf(obj)
  }

  /** What is known about a request that is put together with a builder or held in a variable. */
  private requestOf(n: Node | null | undefined): NonNullable<CallData['to']> {
    const out: NonNullable<CallData['to']> = {}
    const isWhole = n?.type === 'method_invocation' && n.childForFieldName('name')?.text === 'build'
    for (let at = n; at; ) {
      const [first] = at.childForFieldName('arguments') ? argumentsOf(at) : []
      if (at.type === 'identifier') {
        const known = this.lookup(at.text)
        if (known.k !== 'local') break
        // A builder in a variable may have been told more in between.
        return { ...this.requests.get(known.i), ...out }
      }
      if (at.type === 'object_creation_expression') {
        const type = at.childForFieldName('type')?.text ?? ''
        const verb = /^Http(Get|Post|Put|Delete|Patch|Head)$/.exec(type)?.[1]
        if (verb) out.http ??= verb.toUpperCase()
        if (first && (verb || type.startsWith('ProducerRecord'))) out.text ??= this.urlOf(first)
        break
      }
      if (at.type !== 'method_invocation') break
      const name = at.childForFieldName('name')?.text ?? ''
      const obj = at.childForFieldName('object')
      if (/^(?:uri|url|newBuilder)$/.test(name) && first) out.text ??= this.urlOf(first)
      else if (name === 'method' && first) out.http ??= /[A-Z]{3,}/.exec(first.text)?.[0] ?? ''
      else if (/^(?:GET|POST|PUT|DELETE|PATCH|HEAD|get|post|put|delete|patch|head)$/.test(name)) {
        out.http ??= name.toUpperCase()
        if (first && obj?.text === 'RequestEntity') out.text ??= this.urlOf(first)
      }
      at = obj
    }
    if (isWhole && out.text) out.http ??= 'GET'
    if (!out.http) delete out.http
    return out
  }

  private sent(name: string, first: Node): CallData['to'] {
    if (VAGUE.has(name) && !URL_LIKE.test(first.text) && first.type !== 'identifier') return undefined
    const request = this.requestOf(first)
    const text = request.text ?? this.urlOf(first)
    const known = text !== '"${...}"' && !(VAGUE.has(name) && !URL_LIKE.test(text) && !request.http)
    return known || request.http ? { ...(known && text.length < 2_000 ? { text } : {}), ...(request.http ? { http: request.http } : {}) } : undefined
  }

  private setText(i: number, text: string): void {
    if (text.length > MAX_TEXT) this.texts.delete(i)
    else this.texts.set(i, text)
  }

  private visit(n: Node): Expr {
    if (!SCOPES.has(n.type)) return this.visitNode(n)
    this.scopes.push(new Map())
    try {
      return this.visitNode(n)
    } finally {
      this.scopes.pop()
    }
  }

  private visitAll(n: Node): Expr {
    for (const c of kids(n)) this.visit(c)
    return UNKNOWN
  }

  private visitField(n: Node, field: string): Expr {
    const c = n.childForFieldName(field)
    return c ? this.visit(c) : UNKNOWN
  }

  private visitNode(n: Node): Expr {
    const literal = LITERAL_TYPE[n.type]
    if (literal) return { k: 'type', type: literal }
    switch (n.type) {
      case 'identifier':
        return this.lookup(n.text)
      case 'this':
        return { k: 'this' }
      case 'super':
        return { k: 'super' }
      case 'decimal_integer_literal':
      case 'hex_integer_literal':
        return { k: 'type', type: /[lL]$/.test(n.text) ? 'long' : 'int' }
      case 'parenthesized_expression': {
        const inner = kids(n).find((c) => !isComment(c))
        return inner ? this.visit(inner) : UNKNOWN
      }
      case 'class_literal':
        return { k: 'type', type: `Class<${kids(n)[0]?.text ?? '?'}>` }
      case 'field_access':
        return { k: 'field', obj: this.visitField(n, 'object'), name: n.childForFieldName('field')?.text ?? '' }
      case 'array_access':
        this.visitField(n, 'index')
        return { k: 'elem', of: this.visitField(n, 'array') }
      case 'assignment_expression': {
        this.visitField(n, 'right')
        const left = this.visitField(n, 'left')
        if (left.k === 'local' && STRING_TYPES.has(this.locals[left.i]?.type || 'var')) {
          const [before, right] = [this.texts.get(left.i), this.textOf(n.childForFieldName('right'))]
          // Another value may be set in another branch: both count, one after the other.
          this.setText(left.i, before === undefined ? right : `${before} + ${n.childForFieldName('operator')?.type === '+=' ? '' : '";" + '}${right}`)
        }
        return left
      }
      case 'cast_expression':
        this.visitField(n, 'value')
        noteInPlace(n.childForFieldName('value'), n.childForFieldName('type')?.text ?? '', this.inPlace)
        return { k: 'type', type: n.childForFieldName('type')?.text ?? '' }
      case 'object_creation_expression': {
        const made: Expr = { k: 'type', type: n.childForFieldName('type')?.text ?? '' }
        noteInPlace(n, '', this.inPlace)
        this.visitConstructor(n, made)
        for (const c of kids(n)) if (c.type === 'class_body') this.visit(c)
        return made
      }
      case 'array_creation_expression':
        this.visitAll(n)
        return { k: 'type', type: `${n.childForFieldName('type')?.text ?? ''}${'[]'.repeat(kids(n).reduce((dims, c) => dims + (c.type === 'dimensions_expr' ? 1 : c.type === 'dimensions' ? c.text.split('[').length - 1 : 0), 0))}` }
      case 'explicit_constructor_invocation': {
        const which = n.childForFieldName('constructor')?.text
        if (which !== 'this' && which !== 'super') return this.visitAll(n)
        noteGiven(n, which, this.inPlace)
        this.visitConstructor(n, { k: which })
        return UNKNOWN
      }
      case 'return_statement': {
        const [value] = kids(n).filter((c) => !isComment(c))
        if (isFunction(value)) noteInPlace(value, this.ret, this.inPlace)
        const result = value ? this.visit(value) : UNKNOWN
        if (result.k !== 'unknown') this.returns.push(result)
        return UNKNOWN
      }
      case 'ternary_expression': {
        this.visitField(n, 'condition')
        const yes = this.visitField(n, 'consequence')
        const no = this.visitField(n, 'alternative')
        return yes.k === 'unknown' ? no : no.k === 'unknown' ? yes : { k: 'either', of: [yes, no] }
      }
      case 'method_invocation':
        return this.visitCall(n)
      case 'method_reference':
        return this.visitReference(n)
      case 'lambda_expression':
        return this.visitLambda(n)
      case 'local_variable_declaration':
        for (const d of kids(n)) {
          const name = d.type === 'variable_declarator' ? d.childForFieldName('name')?.text : undefined
          if (!name) continue
          const type = declaredType(n.childForFieldName('type'), d)
          const init = this.visitField(d, 'value')
          if (isFunction(d.childForFieldName('value'))) noteInPlace(d.childForFieldName('value'), type, this.inPlace)
          const value = STRING_TYPES.has(type) ? d.childForFieldName('value') : null
          const text = value && this.textOf(value)
          this.declare({ name, type: type === 'var' ? '' : type, init })
          const at = this.locals.length - 1
          if (text) this.setText(at, text)
          else if (URL_TYPES.has(type)) this.setText(at, this.urlOf(d.childForFieldName('value')))
          if (REQUEST_TYPES.test(type)) {
            const request = this.requestOf(d.childForFieldName('value'))
            if (request.text || request.http) this.requests.set(at, request)
          }
        }
        return UNKNOWN
      case 'enhanced_for_statement': {
        const each = this.visitField(n, 'value')
        const type = n.childForFieldName('type')?.text ?? ''
        const name = n.childForFieldName('name')?.text ?? ''
        this.declare({ name, type: type === 'var' ? '' : type, each })
        return this.visitField(n, 'body')
      }
      case 'resource': {
        const init = kids(n).length === 1 ? this.visitAll(n) : this.visitField(n, 'value')
        const name = n.childForFieldName('name')?.text
        const type = n.childForFieldName('type')?.text ?? ''
        if (name) this.declare(type === 'var' ? { name, type: '', init } : { name, type })
        return UNKNOWN
      }
      case 'catch_formal_parameter':
        this.declare({ name: n.childForFieldName('name')?.text ?? '', type: kids(n).find((c) => c.type === 'catch_type')?.text ?? '' })
        return UNKNOWN
      case 'instanceof_expression': {
        this.visitField(n, 'left')
        const name = n.childForFieldName('name')?.text
        if (name) this.declare({ name, type: n.childForFieldName('right')?.text ?? '' })
        return { k: 'type', type: 'boolean' }
      }
      case 'type_pattern': {
        const [type, name] = kids(n)
        if (type && name) this.declare({ name: name.text, type: type.text })
        return UNKNOWN
      }
      // Methods of an anonymous class are read as part of the enclosing method.
      case 'method_declaration':
        for (const p of paramsOf(n.childForFieldName('parameters'))) this.declare({ name: p.name, type: p.type })
        return this.returning(n.childForFieldName('type')?.text ?? '', () => this.visitField(n, 'body')).body
      case 'binary_expression':
        this.visitAll(n)
        return /^(==|!=|<|>|<=|>=|&&|\|\|)$/.test(n.childForFieldName('operator')?.type ?? '') ? { k: 'type', type: 'boolean' } : UNKNOWN
      default:
        return this.visitAll(n)
    }
  }

  private visitConstructor(n: Node, obj: Expr): void {
    const args = argumentsOf(n)
    const call: CallData = { name: '<init>', argc: args.length, obj, args: [], line: lineOf(n) }
    const i = this.calls.push(call) - 1
    if (args[0] && obj.k === 'type' && NAMED_TYPES.test(obj.type)) call.text = this.textOf(args[0])
    call.args = args.map((a) => (a.type === 'lambda_expression' ? this.visitLambdaOf(a, i) : this.visit(a)))
  }

  private visitCall(n: Node): Expr {
    const nameNode = n.childForFieldName('name')
    const call: CallData = { name: nameNode?.text ?? '', argc: 0, args: [], line: lineOf(nameNode ?? n) }
    const i = this.calls.push(call) - 1
    const obj = n.childForFieldName('object')
    // Iface.super.foo(): "super" is a separate child after the object
    if (obj && obj.type !== 'super' && n.children.some((c) => c?.type === 'super')) call.obj = { k: 'super', of: obj.text }
    else if (obj) call.obj = this.visit(obj)
    const args = argumentsOf(n)
    call.argc = args.length
    call.args = args.map((a) => (a.type === 'lambda_expression' ? this.visitLambdaOf(a, i) : this.visit(a)))
    if (SQL_CALLS.has(call.name) && args[0] && obj) call.sql = this.textOf(args[0])
    else if (call.name === 'append') this.append(obj, args[0])
    const to = args[0] && obj && SENDING.test(call.name) ? this.sent(call.name, args[0]) : undefined
    if (to) call.to = to
    if (to?.text && args[1] && args.length > 2) to.key = this.textOf(args[1])
    if (args[0] && SETTING_UP.test(call.name)) call.text = args[0].type.endsWith('integer_literal') ? args[0].text : this.textOf(args[0])
    return { k: 'call', i }
  }

  /** builder.append("a").append("b"): the inner calls come first. */
  private append(on: Node | null, text: Node | undefined): void {
    let n = on
    while (n?.type === 'method_invocation' && n.childForFieldName('name')?.text === 'append') n = n.childForFieldName('object')
    const at = n?.type === 'identifier' ? this.lookup(n.text) : UNKNOWN
    const before = at.k === 'local' ? this.texts.get(at.i) : undefined
    if (at.k === 'local' && before !== undefined) this.setText(at.i, `${before} + ${this.textOf(text)}`)
  }

  private visitReference(n: Node): Expr {
    const parts = kids(n).filter((c) => c.type !== 'type_arguments')
    const [target] = parts
    const name = parts.at(-1)
    if (!target || !name || parts.length < 2 || name.type !== 'identifier') {
      const obj = target ? this.visit(target) : UNKNOWN // Foo::new
      return target?.type.endsWith('type_identifier') || obj.k === 'name' ? { k: 'type', type: target?.text ?? '' } : UNKNOWN
    }
    const obj: Expr = /type/.test(target.type) ? { k: 'type', type: target.text } : this.visit(target)
    return { k: 'ref', i: this.calls.push({ name: name.text, argc: -1, obj, args: [], line: lineOf(name) }) - 1 }
  }

  private visitLambdaOf(n: Node, call: number): Expr {
    this.scopes.push(new Map())
    try {
      return this.visitLambda(n, call)
    } finally {
      this.scopes.pop()
    }
  }

  private visitLambda(n: Node, call?: number): Expr {
    const params = n.childForFieldName('parameters')
    if (params?.type === 'formal_parameters') {
      for (const p of paramsOf(params)) this.declare(p.type === 'var' ? { name: p.name, type: '' } : { name: p.name, type: p.type })
    } else if (params) {
      const names = params.type === 'identifier' ? [params] : kids(params)
      names.forEach((p, pos) => this.declare({ name: p.text, type: '', ...(call === undefined ? {} : { lambda: { call, pos } }) }))
    }
    const body = n.childForFieldName('body')
    if (!body) return { k: 'lambda' }
    const inner = this.returning('', () => this.visit(body))
    const result = body.type === 'block' ? inner.returned : inner.body
    return result ? { k: 'lambda', body: result } : { k: 'lambda' }
  }
}
