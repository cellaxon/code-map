// Plain data extracted from one source file. Nothing here refers to a syntax tree, so it can be
// serialised, cached, or sent between threads. Names out of the source are the keys of a Map: in an
// object, "toString" or "constructor" would find what every object has.

/** An expression, reduced to what type inference needs. */
export type Expr =
  | { k: 'this' }
  | { k: 'super'; of?: string }
  /** Orders.this, in a class within Orders. */
  | { k: 'outer'; name: string }
  /** Parameter, local variable, lambda parameter...: index into MethodData.locals. */
  | { k: 'local'; i: number }
  /** An identifier that is not a local: a field or a class name. */
  | { k: 'name'; name: string }
  | { k: 'field'; obj: Expr; name: string }
  /** Index into MethodData.calls. */
  | { k: 'call'; i: number }
  /** The type is written in the source: new T(), (T) x, a literal. */
  | { k: 'type'; type: string }
  | { k: 'elem'; of: Expr }
  /** One or the other: a ? b : c. */
  | { k: 'either'; of: [Expr, Expr] }
  | { k: 'lambda'; body?: Expr }
  /** Method reference; index into MethodData.calls. */
  | { k: 'ref'; i: number }
  | { k: 'unknown' }

export interface LocalData {
  name: string
  /** Declared type; empty when it has to be inferred. */
  type: string
  init?: Expr
  /** Loop variable: the iterated expression. */
  each?: Expr
  /** Untyped lambda parameter: the call the lambda is passed to and the parameter position. */
  lambda?: { call: number; pos: number; /** Which argument of the call the lambda is, when it is not the first. */ arg?: number }
  /** Of a variable for a query or a part of one: what else is put into it. */
  set?: Expr[]
}

export interface CallData {
  /** "<init>" for a constructor; `obj` is then the type that is created. */
  name: string
  /** Source of the first argument of a call that may run SQL, with local variables replaced by what they hold. */
  sql?: string
  /** Of a call that may send something: the source of the address or the name of the queue, and the HTTP method. */
  to?: { text?: string; http?: string; /** Source of the second argument, when there are more: the routing key of RabbitMQ. */ key?: string }
  /** Of a call that sets up a schedule, a queue or an exchange: the source of its first argument. */
  text?: string
  /** Number of arguments, or -1 for a method reference. */
  argc: number
  obj?: Expr
  args: Expr[]
  line: number
}

export interface AnnotationData {
  name: string
  /** Attribute name to the source text of its values; an array initialiser gives several. */
  args: Record<string, string[]>
  line: number
}

export interface ParamData {
  name: string
  type: string
  varargs?: boolean
  annotations: string[]
  /** Source text of the name of the bean that is asked for: @Qualifier("x"). */
  bean?: string
  /** Source text of @Value. */
  value?: string
}

/**
 * Implementations that are written where they are used and have no class of their own: types of anonymous classes
 * and of what a lambda is put into, and constructors that are given a lambda.
 */
export interface InPlace {
  types: string[]
  /** Type to create, number of arguments and the position of the lambda. */
  given: [type: string, argc: number, pos: number][]
}

export interface MethodData {
  name: string
  params: ParamData[]
  typeParams: string[]
  /** What a type parameter has to extend: the first type of its bound. */
  bounds?: Map<string, string>
  ret: string
  annotations: AnnotationData[]
  /** Line of the method name. */
  line: number
  /** First and last line of the declaration, annotations included. */
  start: number
  endLine: number
  hasBody: boolean
  /** Private or static: no class below can replace it. */
  fixed?: true
  calls: CallData[]
  /** The first params.length entries are the parameters. */
  locals: LocalData[]
  /** What it returns, one for each return statement that says something. */
  returns?: Expr[]
  inPlace?: InPlace
}

/** A field or getter that connects an entity to another one, or to a collection with a table of its own. */
export interface RelationData {
  /** Name of the annotation: OneToMany, ElementCollection... */
  kind: string
  name: string
  type: string
  annotations: AnnotationData[]
  line: number
}

export type ClassKind = 'class' | 'interface' | 'record' | 'enum' | 'annotation'

export interface ClassData {
  fqn: string
  name: string
  kind: ClassKind
  /** FQN of the enclosing class. */
  outer?: string
  abstract: boolean
  line: number
  typeParams: string[]
  bounds?: Map<string, string>
  annotations: AnnotationData[]
  superclass?: string
  interfaces: string[]
  fields: Map<string, string>
  /** Fields that ask for a bean with an annotation, and the source text of the name they ask for, if any. @Resource looks for the name of the field first. */
  injected?: Map<string, { bean?: string; resource?: true }>
  relations?: RelationData[]
  /** Source text of the values of String constants. */
  constants: Map<string, string>
  /** Fields that Spring fills from the configuration, and the source text of what it looks up: @Value("${shop.url}"). */
  values?: Map<string, string>
  /** In the values of fields. */
  inPlace?: InPlace
  methods: MethodData[]
}

export interface JavaFileData {
  file: string
  pkg: string
  /** Simple name to fully qualified name. */
  imports: Map<string, string>
  /** Packages (or classes) imported with a wildcard. */
  stars: string[]
  /** Statically imported member name to its class; '*' entries are listed in staticStars. */
  statics: Map<string, string>
  staticStars: string[]
  classes: ClassData[]
  /** First line the grammar could not parse. */
  syntaxErrorLine?: number
}

export interface StatementData {
  id: string
  tag: 'select' | 'insert' | 'update' | 'delete'
  line: number
  /** The SQL without tags; parts it includes are left as marks, see includedSql. */
  sql: string
}

export interface MapperFileData {
  file: string
  namespace: string
  statements: StatementData[]
  /** Reusable parts, <sql id="...">, by ID. */
  fragments: [id: string, sql: string][]
  elements: MapperElement[]
}

/** A statement, a reusable part or a result map: what can change and what else that touches. */
export interface MapperElement {
  /** Kind and full ID, such as "map:shop.OrderMapper.order". */
  key: string
  tag: string
  id: string
  line: number
  /** Keys of the elements it uses. */
  uses: string[]
}
