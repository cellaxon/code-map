// Plain data extracted from one source file. Nothing here refers to a syntax tree, so it can be
// serialised, cached, or sent between threads. Names out of the source are the keys of a Map: in an
// object, "toString" or "constructor" would find what every object has.

/** A type as it is written. References are left out: they change nothing about what can be called. */
export interface TypeData {
  /** Path without type arguments; "()" for a tuple, "[]" for an array or a slice, "fn" for a function, whose first argument is what it returns and the others what it takes. */
  name: string
  args?: TypeData[]
  /** Something that implements the trait of this name: dyn, impl. */
  dyn?: true
}

/** An expression, reduced to what type inference, routes and SQL need. "await" is left out. */
export type Expr =
  | { k: 'self' }
  /** Parameter, variable or closure parameter: index into FunctionData.locals. */
  | { k: 'local'; i: number }
  /** A constant, a unit struct or a variant. */
  | { k: 'path'; path: string }
  | { k: 'field'; of: Expr; name: string }
  /** Index into FunctionData.calls. */
  | { k: 'call'; i: number }
  /** What is left after "?". */
  | { k: 'try'; of: Expr }
  /** One of a list, or what an option holds. */
  | { k: 'elem'; of: Expr }
  /** What a pattern such as Some(x) or Shape::Round { size } takes out of a value. */
  | { k: 'part'; of: Expr; name: string; at: string }
  /** The type is written in the source. A struct may be made of variables and calls. */
  | { k: 'type'; type: TypeData; of?: Expr[] }
  | { k: 'text'; text: string }
  /** The contents of a file next to this one. */
  | { k: 'file'; path: string }
  /** Text put together from parts. */
  | { k: 'join'; of: Expr[] }
  | { k: 'tuple'; of: Expr[] }
  /** A list with its first element, and the others if there is text in them. */
  | { k: 'list'; of?: Expr; more?: Expr[] }
  /** One or the other: the branches of an if or a match. */
  | { k: 'either'; of: Expr[] }
  /** The calls in it are those from `from` up to `to`. */
  | { k: 'closure'; value: Expr; from: number; to: number; line: number }
  /** What a closure is given that is an argument of a call: parameter `at` of argument `arg`. */
  | { k: 'given'; call: number; arg: number; at: number }
  | { k: 'unknown' }

export interface LocalData {
  name: string
  type?: TypeData
  init?: Expr
  /** Text that is added later: sql.push_str("..."). */
  more?: Expr[]
  /** The variable before this value was assigned to it. */
  was?: number
}

export interface CallData {
  /** Last part of the path, or the name of the method. */
  name: string
  /** Of a function that is not called as a method. */
  path?: string
  /** Of a method: what it is called on. */
  on?: Expr
  /** Type arguments that are written in the call. */
  types?: TypeData[]
  args: Expr[]
  line: number
  /** The function is handed on instead of called. */
  ref?: true
  /** What is written in the brackets of a macro, as far as it can be read as arguments. */
  macro?: true
}

export interface FunctionData {
  name: string
  /** Line of the name. */
  line: number
  /** First and last line of the declaration, attributes included. */
  start: number
  endLine: number
  hasBody: boolean
  /** It takes self. */
  method?: true
  /** Names of the attributes above it. */
  attributes?: string[]
  /** The address that utoipa is told: #[utoipa::path(get, path = "/orders")]. */
  route?: { http: string[]; path: string }
  bounds?: Map<string, TypeData[]>
  /** What is brought in with "use a::*" inside of it. */
  globs?: string[]
  params: TypeData[]
  ret?: TypeData
  /** The first params.length entries are the parameters. */
  locals: LocalData[]
  calls: CallData[]
  /** What it returns: the last expression, and one for each return statement. */
  returns: Expr[]
}

export interface ItemData {
  kind: 'struct' | 'enum' | 'trait' | 'type' | 'const' | 'mod'
  /** One that is declared in a function is called "function::name", like the functions there. */
  name: string
  line: number
  /** Type parameters in order. */
  params?: string[]
  /** Of a struct; those without a name are called "0", "1"... */
  fields?: Map<string, TypeData>
  /** Of an enum: what each variant holds. */
  variants?: Map<string, Map<string, TypeData>>
  /** What an alias stands for, or the type of a constant. */
  type?: TypeData
  /** Of a constant. */
  value?: Expr
  /** How the text of a constant is put together, if that takes calls or variables. */
  made?: FunctionData
  /** Of a trait. */
  functions?: FunctionData[]
  consts?: ItemData[]
  /** Traits that one that has this trait has as well. */
  supers?: TypeData[]
  derives?: string[]
  /** The field that a derived Deref hands out. */
  deref?: string
  /** The table that it stands for in the database: #[iden = "users"], or what Diesel's table! declares. */
  table?: string
  /** Of the relations of an entity of SeaORM: path of the other entity, by variant. */
  relations?: Map<string, string>
  /** Path of the module that Diesel has for its table. */
  tableOf?: string
  /** Such paths for all tables that its queries start from. */
  base?: string[]
}

export interface ImplData {
  type: TypeData
  trait?: TypeData
  line: number
  bounds?: Map<string, TypeData[]>
  /** Associated types. */
  types?: Map<string, TypeData>
  consts?: ItemData[]
  functions: FunctionData[]
}

/** A module, as far as it is written in this file. */
export interface ModuleData {
  /** Path below the module of the file: "" for the file itself. */
  path: string
  line: number
  /** By a macro. */
  made?: true
  /** Name to full path. */
  uses: Map<string, string>
  globs: string[]
  items: ItemData[]
  impls: ImplData[]
  functions: FunctionData[]
}

export interface RustFileData {
  file: string
  modules: ModuleData[]
  /** Modules in files of their own that are only compiled for tests. */
  testModules?: string[]
  /** First line the grammar could not parse. */
  syntaxErrorLine?: number
}

/** What Cargo.toml says about a crate. */
export interface CrateData {
  /** Folder of the file, empty for the analysed one. */
  dir: string
  /** As the code writes it: with "_" for "-". */
  name: string
  lib?: { name?: string; path?: string }
  bins: { name: string; path?: string }[]
  /** Files that tests, benchmarks and examples start from. */
  others?: string[]
  /** Dependencies under another name than their own. */
  renamed?: Map<string, string>
}

/** A file with SQL that a macro may refer to. */
export interface SqlFileData {
  file: string
  sql: string
}
