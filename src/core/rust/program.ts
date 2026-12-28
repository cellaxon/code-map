// Links the files of a project: which crate and module a file is, and what a name means where it is written.
import type { FunctionInfo, OwnerInfo } from '../code'
import type { CrateData, FunctionData, ImplData, ItemData, ModuleData, RustFileData, SqlFileData, TypeData } from './model'

/** A type with its names looked up. */
export interface RType {
  /** The last part of its name, or "()", "[]", "fn" as in TypeData. */
  name: string
  args: (RType | undefined)[]
  item?: TypeInfo
  /** Full path of a type of a library. */
  path?: string
  /** Anything that has this trait. */
  dyn?: true
  /** Further traits that it has. */
  also?: RType[]
  /** What a function that a macro has written hands out: this, or something that holds it. */
  guess?: true
}

export interface ModuleInfo extends OwnerInfo {
  crate: string
  data: ModuleData
  methods: RustFunction[]
  types: Map<string, TypeInfo | ModuleInfo | AliasInfo>
  values: Map<string, RustFunction | ConstInfo>
  isModule: true
}
export interface TypeInfo extends OwnerInfo {
  kind: 'struct' | 'enum' | 'trait' | 'external'
  data: ItemData
  module: ModuleInfo
  methods: RustFunction[]
  impls: ImplInfo[]
  /** Of a trait: the types that have it. */
  implementers: ImplInfo[]
}
interface AliasInfo {
  alias: ItemData
  module: ModuleInfo
}
export interface ConstInfo {
  const: ItemData
  module: ModuleInfo
  /** Where "Self" may be used in it. */
  on?: RType
}
export interface ImplInfo {
  data: ImplData
  module: ModuleInfo
  /** What it is written for. */
  type: RType
  trait?: RType
  methods: RustFunction[]
}
export interface RustFunction extends FunctionInfo {
  owner: ModuleInfo | TypeInfo
  data: FunctionData
  module: ModuleInfo
  /** Type of "self". */
  on?: RType
  impl?: ImplInfo
}
/** Where a type is written, which decides what its names mean. */
export interface Scope {
  module: ModuleInfo
  on?: RType | undefined
  /** Type parameters. */
  params?: Map<string, RType | undefined>
  /** Modules that are brought in inside of a function. */
  globs?: string[]
}
export type Found = TypeInfo | ModuleInfo | AliasInfo | RustFunction | ConstInfo | { variant: string; of: TypeInfo } | { external: string }

export const isModule = (x: object | undefined): x is ModuleInfo => !!x && 'isModule' in x
export const isType = (x: object | undefined): x is TypeInfo => !!x && 'implementers' in x
export const isFunction = (x: object | undefined): x is RustFunction => !!x && 'hasBody' in x
export const isConst = (x: object | undefined): x is ConstInfo => !!x && 'const' in x

/** They stand for what is in them: what is called on them is called on that. */
const POINTERS = new Set(
  'Arc Box Rc Weak Cow Ref RefMut MutexGuard RwLockReadGuard RwLockWriteGuard OwnedMutexGuard Pin LazyLock LazyCell OnceLock OnceCell Lazy Future BoxFuture LocalBoxFuture IntoFuture State Extension Json Path Query Form Data Valid ManuallyDrop ArcSwap Guard'.split(' '),
)
/** Of those, the ones that have a field for it: `json.0`. */
const NEWTYPES = new Set(['State', 'Extension', 'Json', 'Path', 'Query', 'Form', 'Data', 'Valid'])
/** The type of the project that this is. Types of libraries for which the project has written something do not count. */
export const ownItem = (t: RType): TypeInfo | undefined => (t.item?.kind === 'external' ? undefined : t.item)
/** Derives that add nothing but what a trait of a library has. */
const PLAIN = /^(?:Clone|Copy|Debug|Default|PartialEq|Eq|PartialOrd|Ord|Hash|Serialize|Deserialize|Error|Display|FromRow|ToSchema|JsonSchema)$/
/** Whether a macro may have added functions to a type that are not in the source. */
export const hasMore = (t: TypeInfo): boolean => !!t.data.derives?.some((d) => !PLAIN.test(d))
const lastOf = (path: string): string => path.slice(path.lastIndexOf(':') + 1)
/** A name that a crate of its own cannot have. */
const BINARY = (crate: string, name: string): string => `${crate}(${name})`

export class Program {
  readonly modules = new Map<string, ModuleInfo>()
  readonly types: TypeInfo[] = []
  readonly functions: RustFunction[] = []
  readonly functionById = new Map<string, RustFunction>()
  readonly methodsByName = new Map<string, RustFunction[]>()
  /** Files with SQL by their place. */
  readonly sqlFiles: Map<string, SqlFileData>
  private readonly crates = new Set<string>()
  private readonly impls: ImplInfo[] = []
  /** Types of libraries for which the project has written something, by name. */
  private readonly externals = new Map<string, TypeInfo>()
  private readonly found = { type: new Map<ModuleInfo, Map<string, Found | undefined>>(), value: new Map<ModuleInfo, Map<string, Found | undefined>>() }
  private readonly globs = new Map<ModuleInfo, (ModuleInfo | TypeInfo)[]>()
  private readonly folderOfCrate = new Map<string, string>()

  constructor(
    readonly files: RustFileData[],
    readonly manifests: CrateData[],
    sql: SqlFileData[],
  ) {
    this.sqlFiles = new Map(sql.map((s) => [s.file, s]))
    for (const { file, crate, path } of placeFiles(files, manifests)) {
      this.crates.add(crate)
      for (const data of file.modules) this.addModule(data, file.file, crate, [crate, path, data.path].filter(Boolean).join('::'))
    }
    // A parent may only be there as a folder.
    for (const m of this.modules.values()) {
      const parent = this.modules.get(m.fqn.slice(0, Math.max(0, m.fqn.lastIndexOf('::'))))
      if (parent && !parent.types.has(m.name)) parent.types.set(m.name, m)
    }
    for (const m of this.modules.values()) this.addImpls(m)
    this.name()
  }

  /** Folder of the crate that a module belongs to, empty for the analysed one. */
  crateFolder(m: ModuleInfo): string {
    return this.folderOfCrate.get(m.crate) ?? ''
  }

  // --- declarations ----------------------------------------------------------------------------------------------

  private addModule(data: ModuleData, file: string, crate: string, fqn: string): void {
    if (this.modules.has(fqn)) return
    const m: ModuleInfo = { id: fqn, name: lastOf(fqn), fqn, file, line: data.line, crate, data, methods: [], types: new Map(), values: new Map(), isModule: true }
    this.modules.set(fqn, m)
    if (!this.folderOfCrate.has(crate)) this.folderOfCrate.set(crate, folderOf(file, this.manifests))
    for (const f of data.functions) {
      const added = this.function(f, m, m)
      m.values.set(f.name, added)
    }
    for (const item of data.items) {
      if (item.kind === 'const') m.values.set(item.name, { const: item, module: m })
      else if (item.kind === 'type') m.types.set(item.name, { alias: item, module: m })
      else if (item.kind !== 'mod') {
        const t: TypeInfo = { id: `${fqn}::${item.name}`, name: lastOf(item.name), fqn: `${fqn}::${item.name}`, file, line: item.line, kind: item.kind, data: item, module: m, methods: [], impls: [], implementers: [] }
        m.types.set(item.name, t)
        this.types.push(t)
        const on: RType = { name: t.name, args: [], item: t, dyn: true }
        for (const f of item.functions ?? []) this.function(f, t, m, on)
      }
    }
  }

  private function(data: FunctionData, owner: ModuleInfo | TypeInfo, module: ModuleInfo, on?: RType, impl?: ImplInfo): RustFunction {
    const { name, line, start, endLine, hasBody } = data
    const f: RustFunction = { id: '', name: lastOf(name), owner, file: module.file, line, start, endLine, hasBody, data, module, ...(on ? { on } : {}), ...(impl ? { impl } : {}) }
    owner.methods.push(f)
    this.functions.push(f)
    const same = this.methodsByName.get(f.name)
    if (on && same) same.push(f)
    else if (on) this.methodsByName.set(f.name, [f])
    return f
  }

  private addImpls(m: ModuleInfo): void {
    for (const data of m.data.impls) {
      const params = paramsOf(data.bounds, (t) => this.type(t, { module: m }))
      const type = this.type(data.type, { module: m, params }) ?? { name: data.type.name, args: [] }
      const trait = data.trait && this.type(data.trait, { module: m, params, on: type })
      let owner = type.dyn && type.item?.kind === 'trait' && params.has(data.type.name) ? undefined : type.item
      if (!owner) {
        const name = lastOf(data.type.name) || data.type.name
        owner = this.externals.get(name)
        if (!owner) {
          const id = `${m.fqn}::${name}`
          owner = { id, name, fqn: id, file: m.file, line: data.line, kind: 'external', data: { kind: 'struct', name, line: data.line }, module: m, methods: [], impls: [], implementers: [] }
          this.externals.set(name, owner)
          this.types.push(owner)
        }
      }
      const impl: ImplInfo = { data, module: m, type: { ...type, item: owner }, methods: [], ...(trait ? { trait } : {}) }
      for (const f of data.functions) impl.methods.push(this.function(f, owner, m, type.item ? type : { ...type, item: owner }, impl))
      owner.impls.push(impl)
      this.impls.push(impl)
      trait?.item?.implementers.push(impl)
    }
  }

  /** IDs have the trait in them only where a type has several functions of the same name. */
  private name(): void {
    for (const owner of [...this.modules.values(), ...this.types]) {
      const same = Map.groupBy(owner.methods, (f) => f.data.name)
      for (const f of owner.methods) {
        const trait = f.impl?.data.trait
        const of = trait?.args?.length ? `<${trait.args.map((a) => lastOf(a.name)).join()}>` : ''
        const base = `${owner.id}#${f.data.name}${(same.get(f.data.name)?.length ?? 0) > 1 && trait ? `@${lastOf(trait.name)}${of}` : ''}`
        let id = base
        // The same function for several platforms.
        for (let i = 2; this.functionById.has(id); i++) id = `${base}@${i}`
        f.id = id
        this.functionById.set(id, f)
      }
    }
  }

  // --- names ---------------------------------------------------------------------------------------------------------

  /** What a path means in a module. Types and values may share a name. */
  find(path: string, m: ModuleInfo, wants: 'type' | 'value', depth = 0): Found | undefined {
    let known = this.found[wants].get(m)
    if (!known) this.found[wants].set(m, (known = new Map()))
    const hit = known.get(path)
    if (hit || known.has(path)) return hit
    if (depth > 16) return undefined
    known.set(path, undefined)
    const is = this.search(path.startsWith('::') ? path.slice(2) : path, m, wants, depth)
    known.set(path, is)
    return is
  }

  private search(path: string, m: ModuleInfo, wants: 'type' | 'value', depth: number): Found | undefined {
    const [head = '', ...rest] = path.split('::')
    const inside = (start: ModuleInfo | undefined, names: string[]): Found | undefined => start && this.walk(start, names, wants, depth)
    if (head === 'crate') return inside(this.modules.get(m.crate), rest)
    if (head === 'self') return inside(m, rest)
    if (head === 'super') return inside(this.modules.get(m.fqn.slice(0, Math.max(0, m.fqn.lastIndexOf('::')))), rest)
    const used = m.data.uses[head]
    const own = this.walk(m, [head, ...rest], wants, depth, true)
    // A module and a function that is brought in may have the same name.
    if (own && !(used && wants === 'value' && !rest.length && isModule(own))) return own
    if (used && used !== head) {
      const full = [used, ...rest].join('::')
      const start = used.split('::')[0] ?? ''
      // use sqlx::sqlx is not a circle, use a::b with a module a is.
      if (start === head && !this.crates.has(start)) return { external: full }
      return this.find(full, m, wants, depth + 1) ?? (this.isOwn(start, m) ? undefined : { external: full })
    }
    if (this.crates.has(head) && (rest.length || used)) return inside(this.modules.get(head), rest)
    const real = this.renamed(head, m)
    if (real) return inside(this.modules.get(real), rest)
    for (const from of this.broughtIn(m)) {
      const hit = isModule(from) ? (this.walk(from, [head, ...rest], wants, depth, true) ?? (head in from.data.uses ? this.find(path, from, wants, depth + 1) : undefined)) : rest.length ? undefined : this.inType(from, head)
      if (hit && !('external' in hit)) return hit
    }
    return rest.length ? { external: path } : undefined
  }

  /**
   * The modules and enums whose names a module has through "use a::*", also those that these have in the same way.
   * Modules often bring in each other, so a name must not be looked up along every way there is.
   */
  private broughtIn(m: ModuleInfo): (ModuleInfo | TypeInfo)[] {
    const all = new Set<ModuleInfo | TypeInfo>([m])
    for (const from of all) if (isModule(from)) for (const x of this.globsOf(from)) all.add(x)
    all.delete(m)
    return [...all]
  }

  private globsOf(m: ModuleInfo): (ModuleInfo | TypeInfo)[] {
    const known = this.globs.get(m)
    if (known) return known
    const all: (ModuleInfo | TypeInfo)[] = []
    // The place itself may have come in through another one that was read before.
    this.globs.set(m, all)
    for (const g of m.data.globs) {
      if (!this.isOwn(g.split('::')[0] ?? '', m)) continue
      const is = this.find(g, m, 'type') ?? this.modules.get(this.renamed(g, m) ?? (this.crates.has(g) ? g : ''))
      const of = is && 'alias' in is ? this.type({ name: g }, { module: m })?.item : is
      if (isModule(of) || isType(of)) all.push(of)
    }
    return all
  }

  private renamed(name: string, m: ModuleInfo): string | undefined {
    const dir = this.crateFolder(m)
    const real = this.manifests.find((c) => c.dir === dir)?.renamed?.[name]
    return real && this.crates.has(real) ? real : undefined
  }

  private isOwn(start: string, m: ModuleInfo): boolean {
    return ['crate', 'self', 'super'].includes(start) || this.crates.has(start) || m.types.has(start) || start in m.data.uses || !!this.renamed(start, m)
  }

  /** `directly`: without what the module brings in from elsewhere. */
  private walk(m: ModuleInfo, names: string[], wants: 'type' | 'value', depth: number, directly = false): Found | undefined {
    if (!names.length) return m
    const whole = names.join('::')
    const own = (wants === 'value' ? m.values.get(whole) : undefined) ?? m.types.get(whole)
    const isBroughtIn = wants === 'value' && isModule(own) && whole in m.data.uses
    // mod list; pub use list::handler as list;
    if (own && !isBroughtIn) return own
    const [head = '', ...rest] = names
    const next = m.types.get(head)
    if (next && rest.length) {
      if (isModule(next)) return this.walk(next, rest, wants, depth)
      const type = 'alias' in next ? this.type({ name: head }, { module: m }, depth + 1)?.item : next
      return type && this.inType(type, rest[0] ?? '')
    }
    if (directly) return own
    if (head in m.data.uses || m.data.globs.length) return this.find(whole, m, wants, depth + 1)
    return undefined
  }

  private inType(type: TypeInfo, name: string): Found | undefined {
    return type.data.variants && name in type.data.variants ? { variant: name, of: type } : this.memberOf(type, name)
  }

  /** A function or constant of a type. */
  private memberOf(type: TypeInfo, name: string): Found | undefined {
    for (const { data, module, type: on } of type.impls) {
      const c = data.consts?.find((x) => x.name === name)
      if (c) return { const: c, module, on }
    }
    const c = type.data.consts?.find((x) => x.name === name)
    return c ? { const: c, module: type.module } : this.method({ name: type.name, args: [], item: type }, name)
  }

  /** What a path in a function means, where the first part may also be a type parameter or "Self". */
  value(path: string, scope: Scope): Found | undefined {
    const end = path.lastIndexOf('::')
    for (const g of scope.globs ?? []) {
      const from = this.find(g, scope.module, 'type')
      const hit = isModule(from) ? this.walk(from, path.split('::'), 'value', 0) : isType(from) && end < 0 ? this.inType(from, path) : undefined
      if (hit && !('external' in hit)) return hit
    }
    if (end < 0) return this.find(path, scope.module, 'value')
    const [before, name] = [path.slice(0, end), path.slice(end + 2)]
    if (before === 'Self' || scope.params?.has(before)) {
      const on = before === 'Self' ? scope.on : scope.params?.get(before)
      if (!on?.item) return undefined
      if (on.item.data.variants && name in on.item.data.variants) return { variant: name, of: on.item }
      return this.method(on, name) ?? this.memberOf(on.item, name)
    }
    const direct = this.find(path, scope.module, 'value')
    if (direct && !('external' in direct)) return direct
    // Something of the project for a type of a library, such as a trait.
    const type = this.type({ name: before }, scope)
    return (type && this.method(type, name)) ?? direct
  }

  // --- types ------------------------------------------------------------------------------------------------------------

  type(t: TypeData | undefined, scope: Scope, depth = 0): RType | undefined {
    if (!t || t.name === '_' || depth > 12) return undefined
    const args = (t.args ?? []).map((a) => this.type(a, scope, depth + 1))
    if (t.name === 'Self') return scope.on
    if (scope.params?.has(t.name)) return scope.params.get(t.name)
    if (t.name.startsWith('Self::')) return this.associated(scope.on, t.name.slice(6), scope, depth)
    if (/^\W|^fn$/.test(t.name)) return { name: t.name, args }
    const is = this.find(t.name, scope.module, 'type', depth)
    const name = lastOf(t.name)
    if (is && 'alias' in is) {
      const params = new Map((is.alias.params ?? []).map((p, i) => [p, args[i]]))
      return this.type(is.alias.type, { module: is.module, params }, depth + 1)
    }
    if (isType(is)) return { name: is.name, args, item: is, ...(t.dyn || is.kind === 'trait' ? { dyn: true } : {}) }
    if (is && 'variant' in is) return { name: is.of.name, args: [], item: is.of }
    const path = is && 'external' in is ? is.external : undefined
    // "use a::B as C" is still B.
    // What Diesel calls the types of its queries, and its own name for a result.
    if (path && /^diesel(?:_async)?::(?:dsl|helper_types)::/.test(path)) return { name: 'DieselQuery', args: [] }
    const real = name === 'QueryResult' ? 'Result' : path ? lastOf(path) : name
    const item = this.externals.get(real)
    return { name: real, args, ...(path ? { path } : {}), ...(item ? { item } : {}), ...(t.dyn ? { dyn: true } : {}) }
  }

  private associated(on: RType | undefined, name: string, scope: Scope, depth: number): RType | undefined {
    for (const { data, module, type } of on?.item?.impls ?? []) {
      const t = data.types?.[name]
      if (t) return this.type(t, { module, on: type, ...(scope.params ? { params: scope.params } : {}) }, depth + 1)
    }
    return undefined
  }

  /** What "Self::TABLE" or "Self::Dialect::FIND" may be in a function of a trait, by the types that have the trait. */
  valuesOfImplementers(path: string, scope: Scope): Found[] {
    const [, type = '', ...rest] = path.split('::')
    const trait = scope.on?.item
    if (!path.startsWith('Self::') || rest.length > 1 || trait?.kind !== 'trait') return []
    return trait.implementers.flatMap((i) => {
      if (!rest.length) return (i.type.item && this.memberOf(i.type.item, type)) ?? []
      const of = this.associated({ name: trait.name, args: [], item: { ...trait, impls: [i] } }, type, scope, 0)
      return (of?.item && this.memberOf(of.item, rest[0] ?? '')) ?? []
    })
  }

  /** Type parameters of a function, and of what it is in. */
  scopeOf(f: RustFunction, given: (RType | undefined)[] = []): Scope {
    const { module, on, impl } = f
    const outer = paramsOf(impl?.data.bounds, (t) => this.type(t, { module }))
    const own = paramsOf(f.data.bounds, (t) => this.type(t, { module, on, params: outer }))
    if (given.length) [...own.keys()].forEach((name, i) => given[i] && own.set(name, given[i]))
    return { module, on, params: new Map([...outer, ...own]), ...(f.data.globs?.length ? { globs: f.data.globs } : {}) }
  }

  /** The type behind pointers. */
  strip(t: RType | undefined): RType | undefined {
    let at = t
    for (let i = 0; at && (!at.item || at.item.kind === 'external') && POINTERS.has(at.name) && at.args[0] && i < 8; i++) at = at.args[0]
    return at
  }

  field(t: RType | undefined, name: string, depth = 0): RType | undefined {
    if (t && !ownItem(t) && name === '0' && NEWTYPES.has(t.name)) return t.args[0]
    const on = this.strip(t)
    if (!on || depth > 6) return undefined
    if (on.name === '()') return on.args[Number(name)]
    const type = on.item?.data.fields?.[name]
    if (on.item && type) return this.type(type, inside(on))
    return on.item ? this.field(this.target(on), name, depth + 1) : undefined
  }

  /** What a type hands out through Deref. */
  private target(t: RType): RType | undefined {
    const deref = t.item?.impls.find((i) => i.trait?.name === 'Deref')
    if (deref) return this.type(deref.data.types?.Target, { ...inside(t), module: deref.module })
    // #[derive(Deref)] struct Context(Arc<Inner>);
    const { derives, deref: field, fields = {} } = t.item?.data ?? {}
    if (!derives?.includes('Deref')) return undefined
    const [only, ...others] = Object.keys(fields)
    const name = field ?? (others.length ? undefined : only)
    return name === undefined ? undefined : this.type(fields[name], inside(t))
  }

  /** The function that is called on a type under a name: its own, one of its traits, or one of what it stands for. */
  method(t: RType | undefined, name: string, depth = 0): RustFunction | undefined {
    // impl Extra for Arc<Store>
    const written = t && (t.item ?? this.externals.get(t.name))
    const outer = written?.kind === 'external' ? written.methods.find((f) => f.data.name === name) : undefined
    if (outer) return outer
    const on = this.strip(t)
    if (!on || depth > 6) return undefined
    const { item } = on
    if (item) {
      const own = item.methods.filter((f) => f.name === name && f.data.name === name)
      const best = own.find((f) => !f.impl?.trait) ?? own[0]
      if (best) return best
      for (const i of item.impls) {
        const inherited = i.trait?.item && this.ofTrait(i.trait.item, name)
        if (inherited) return inherited
      }
      if (item.kind === 'trait') {
        const inherited = this.ofTrait(item, name)
        if (inherited) return inherited
      }
    }
    for (const other of on.also ?? []) {
      const found = this.method(other, name, depth + 1)
      if (found) return found
    }
    const target = item && this.target(on)
    if (target) return this.method(target, name, depth + 1)
    // impl<T: Base> Extra for T
    return item?.kind === 'trait' || (item && item.kind !== 'external') || on.name === '()' || on.name === 'DieselQuery' ? this.blanket(name) : undefined
  }

  private ofTrait(trait: TypeInfo, name: string, seen = new Set<TypeInfo>()): RustFunction | undefined {
    if (seen.has(trait)) return undefined
    seen.add(trait)
    const own = trait.methods.find((f) => f.name === name)
    if (own) return own
    for (const s of trait.data.supers ?? []) {
      const item = this.type(s, { module: trait.module })?.item
      const found = item && this.ofTrait(item, name, seen)
      if (found) return found
    }
    return undefined
  }

  /** The function that the project adds to types of libraries, if only one has this name. */
  extension(name: string): RustFunction | undefined {
    const all = (this.methodsByName.get(name) ?? []).filter((f) => !isModule(f.owner) && f.owner.kind !== 'trait')
    return all.length === 1 && all[0] && !isModule(all[0].owner) && all[0].owner.kind === 'external' && all[0].impl?.trait?.item ? all[0] : undefined
  }

  private blanket(name: string): RustFunction | undefined {
    const isForAll = (i: ImplInfo | undefined): boolean => !!i?.trait && !!i.data.bounds && i.data.type.name in i.data.bounds
    // Also trait Extra { fn run(self) { ... } } impl<T> Extra for T {}
    const all = (this.methodsByName.get(name) ?? []).filter((f) => isForAll(f.impl) || (!f.impl && f.hasBody && !isModule(f.owner) && f.owner.implementers.some(isForAll)))
    return all.length === 1 ? all[0] : undefined
  }

  /** What may run for a function that a trait declares, by the type that has the trait. */
  implementations(f: RustFunction): Map<TypeInfo, RustFunction> {
    const out = new Map<TypeInfo, RustFunction>()
    if (isModule(f.owner)) return out
    for (const { type, methods } of f.owner.implementers) {
      const own = methods.find((x) => x.name === f.name) ?? (f.hasBody ? f : undefined)
      if (type.item && own) out.set(type.item, own)
    }
    return out
  }
}

/** The names that the parts of a type have where it is declared. */
export function inside(t: RType): Scope {
  const { item } = t as { item: TypeInfo }
  return { module: item.module, on: t, params: new Map((item.data.params ?? []).map((p, i) => [p, t.args[i]])) }
}

/** Each type parameter with what is demanded of it. */
function paramsOf(bounds: Record<string, TypeData[]> | undefined, resolve: (t: TypeData) => RType | undefined): Map<string, RType | undefined> {
  const out = new Map<string, RType | undefined>()
  for (const [name, list] of Object.entries(bounds ?? {})) {
    const [first, ...also] = list.flatMap((t) => resolve(t) ?? []).toSorted((a, b) => Number(!!b.item) - Number(!!a.item))
    out.set(name, first && { ...first, dyn: true, ...(also.length ? { also } : {}) })
  }
  return out
}

// --- files ---------------------------------------------------------------------------------------------------------------

const crateOf = (file: string, manifests: CrateData[]): CrateData | undefined =>
  manifests.filter((c) => !c.dir || file.startsWith(`${c.dir}/`)).reduce<CrateData | undefined>((a, b) => (a && a.dir.length >= b.dir.length ? a : b), undefined)

function folderOf(file: string, manifests: CrateData[]): string {
  return crateOf(file, manifests)?.dir ?? file.slice(0, Math.max(0, file.lastIndexOf('/src/')))
}

interface Placed {
  file: RustFileData
  crate: string
  /** Of the module below the crate. */
  path: string
}

/** Finds the crate and the module of each file. Leaves out what belongs to neither, such as build scripts. */
function placeFiles(files: RustFileData[], manifests: CrateData[]): Placed[] {
  const byDir = new Map<string, { crate: CrateData; files: { file: RustFileData; at: string }[] }>()
  for (const file of files) {
    const dir = folderOf(file.file, manifests)
    const crate = crateOf(file.file, manifests) ?? { dir, name: (dir.slice(dir.lastIndexOf('/') + 1) || 'app').replaceAll('-', '_'), bins: [] }
    const known = byDir.get(dir) ?? { crate, files: [] }
    byDir.set(dir, known)
    known.files.push({ file, at: dir ? file.file.slice(dir.length + 1) : file.file })
  }
  return [...byDir.values()].flatMap(({ crate, files: own }) => placeInCrate(crate, own))
}

function placeInCrate({ name, lib, bins, others = [] }: CrateData, files: { file: RustFileData; at: string }[]): Placed[] {
  const has = (at: string): boolean => files.some((f) => f.at === at)
  const libName = lib?.name ?? name
  const libRoot = [lib?.path, 'src/lib.rs'].find((p) => p && has(p))
  const roots = new Map<string, string>()
  if (libRoot) roots.set(libRoot, libName)
  const binary = (at: string, as: string): void => {
    if (!roots.has(at) && has(at)) roots.set(at, libRoot || roots.size ? BINARY(name, as) : name)
  }
  for (const b of bins) if (b.path) binary(b.path, b.name || 'bin')
  binary('src/main.rs', 'bin')
  for (const { at } of files) {
    const own = /^src\/bin\/([^/]+?)(?:\.rs|\/main\.rs)$/.exec(at)?.[1]
    if (own) binary(at, own)
  }
  // Without a root the files are at least modules of something.
  if (!roots.size) roots.set('src/lib.rs', libName)
  const tests = new Set([...files.flatMap((f) => (f.file.testModules ?? []).map((t) => `${moduleFolder(f.at)}${t.replaceAll('::', '/')}`)), ...others.map((path) => path.replace(/(?:\/mod)?\.rs$/, ''))])
  const declared = (at: string): Set<string> => new Set(files.find((f) => f.at === at)?.file.modules[0]?.items.flatMap((i) => (i.kind === 'mod' ? i.name : [])))
  return files.flatMap(({ file, at }) => {
    const own = roots.get(at)
    if (own) return { file, crate: own, path: '' }
    if (isBelow(at, tests)) return []
    // Several roots may share a folder: the one that names the module has it.
    const around = [...roots].map(([root, crate]) => ({ root, crate, folder: root.slice(0, root.lastIndexOf('/') + 1) })).filter((r) => at.startsWith(r.folder))
    const deepest = Math.max(...around.map((r) => r.folder.length))
    const near = around.filter((r) => r.folder.length === deepest)
    const first = (folder: string): string => (at.slice(folder.length).split('/')[0] ?? '').replace(/\.rs$/, '')
    const root = near.find((r) => declared(r.root).has(first(r.folder))) ?? near[0]
    if (!root) return []
    const path = at.slice(root.folder.length).replace(/\.rs$/, '').replace(/\/mod$/, '')
    return { file, crate: root.crate, path: path.replaceAll('/', '::') }
  })
}

/** Folder that holds the modules a file declares. */
const moduleFolder = (at: string): string => (/(?:^|\/)(?:mod|lib|main)\.rs$/.test(at) ? at.slice(0, at.lastIndexOf('/') + 1) : `${at.replace(/\.rs$/, '')}/`)

function isBelow(at: string, modules: Set<string>): boolean {
  let path = at.replace(/(?:\/mod)?\.rs$/, '')
  for (;;) {
    if (modules.has(path)) return true
    const end = path.lastIndexOf('/')
    if (end < 0) return false
    path = path.slice(0, end)
  }
}
