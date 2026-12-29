import type { AnnotationData, ClassData, InPlace, JavaFileData, MapperElement, MapperFileData, MethodData, StatementData } from './model'
import { plusOf, type Plus } from './mybatis-plus'
import { isClient } from './outgoing'
import { CONFIGURED } from '../sql-tables'
import { parseType, simpleTypeName, type TypeText } from './type-text'

export interface MethodInfo extends MethodData {
  /** `FQN#name(ParamType,...)`: stable across runs and unrelated edits. */
  id: string
  owner: ClassInfo
  file: string
  self?: ClassInfo
}
export interface ClassInfo extends Omit<ClassData, 'methods'> {
  /** The FQN, or `FQN@source-root` for the second and later classes that share an FQN. */
  id: string
  file: string
  unit: JavaFileData
  methods: MethodInfo[]
}

/** A type after name resolution. `cls` is null for library types, type variables and missing sources. */
export interface RType {
  base: string
  cls: ClassInfo | null
  args: RType[]
  dims: number
  /** Known fully qualified name of a type that is not part of the analysed sources. */
  fqn?: string
  /** Several classes match and nothing in the file tells which one is meant. */
  candidates?: ClassInfo[]
  typeVar?: boolean
  /** Only a bound: the type may be another one that extends it. */
  wildcard?: true
}

/** What a field that Spring fills asks for: the bean of that name, or one of its type. Several of those are told apart by the name of the field. */
export interface Injection {
  /** The class with the field. */
  owner: ClassInfo
  bean?: string
  name?: string
  /** The name of the field comes before the type. */
  resource?: true
}

export interface Resolved {
  cls: ClassInfo | null
  fqn?: string
  candidates?: ClassInfo[]
}

export interface Statement extends StatementData {
  file: string
  namespace: string
}

export type Role = 'external' | 'controller' | 'mapper' | 'repository' | 'entity' | 'service' | 'dao' | 'component' | 'class'

export const SQL_ANNOTATIONS: Record<string, 'read' | 'write'> = {
  Select: 'read',
  SelectProvider: 'read',
  Insert: 'write',
  InsertProvider: 'write',
  Update: 'write',
  UpdateProvider: 'write',
  Delete: 'write',
  DeleteProvider: 'write',
}
/** The interfaces of Spring Data that a repository extends. */
export const REPOSITORY_BASES = new Set([
  'Repository',
  'CrudRepository',
  'JpaRepository',
  'PagingAndSortingRepository',
  'ListCrudRepository',
  'ListPagingAndSortingRepository',
  'JpaSpecificationExecutor',
  'QuerydslPredicateExecutor',
  'ReactiveCrudRepository',
  'ReactiveSortingRepository',
  'R2dbcRepository',
  'KeyValueRepository',
  ...['Mongo', 'Elasticsearch', 'Cassandra', 'Couchbase', 'Neo4j'].flatMap((n) => [`${n}Repository`, `Reactive${n}Repository`]),
])

const LOGGER_ANNOTATIONS = new Set(['Slf4j', 'XSlf4j', 'Log', 'Log4j', 'Log4j2', 'CommonsLog', 'JBossLog', 'Flogger', 'CustomLog'])

const STEREOTYPES = ['Component', 'Service', 'Repository', 'Controller', 'RestController', 'ControllerAdvice', 'RestControllerAdvice', 'Configuration', 'Named']

/** String literals and names joined with "+". */
const CONSTANT_EXPRESSION = /^\s*(?:"(?:[^"\\]|\\.)*"|[A-Za-z_$][\w$]*(?:\s*\.\s*[A-Za-z_$][\w$]*)*)(?:\s*\+\s*(?:"(?:[^"\\]|\\.)*"|[A-Za-z_$][\w$]*(?:\s*\.\s*[A-Za-z_$][\w$]*)*))*\s*$/
const CONSTANT_PART = /"(?:[^"\\]|\\.)*"|[A-Za-z_$][\w$]*(?:\s*\.\s*[A-Za-z_$][\w$]*)*/g
const SQL_PART = /"""([\s\S]*?)"""|"((?:[^"\\]|\\.)*)"|\/\*[\s\S]*?\*\/|[A-Za-z_$][\w$]*(?:\s*\.\s*[A-Za-z_$][\w$]*)*/g
/** Longer than any statement; constants that contain each other grow quickly. */
const MAX_SQL = 200_000
/** Only what matters for finding words: line breaks and quotes. */
const unescape = (text: string): string => text.replace(/\\([\s\S])/g, (_, c: string) => (c === '"' || c === "'" || c === '\\' ? c : ' '))
/** One literal: by far the most common value, and nothing to look up. */
const PLAIN = /^(?:"[^"\\]*"|true|false)$/

/** Erased parameters after substitution: save(Foo) overrides save(T) of Base<Foo>, but remove(Long[]) is not remove(Long). */
export const signatureOf = (m: MethodInfo, bindings?: Map<string, RType>): string =>
  m.params
    .map((p) => {
      const t = parseType(p.type)
      const bound = bindings?.get(t.name)
      return (bound ?? t).base + '[]'.repeat(t.dims + (bound?.dims ?? 0))
    })
    .join()

export const SUPERTYPES_OF_ANYTHING = new Set(['Object', 'Serializable', 'Comparable', 'Cloneable'])

export const libraryType = (base: string, args: RType[] = [], dims = 0): RType => ({ base, cls: null, args, dims })

const push = <K, V>(map: Map<K, V[]>, key: K, value: V): void => {
  const list = map.get(key)
  if (list) list.push(value)
  else map.set(key, [value])
}

/** All classes and mapper statements of a project, with name resolution and the class hierarchy. */
export class Program {
  readonly classes: ClassInfo[] = []
  readonly classById = new Map<string, ClassInfo>()
  readonly methodById = new Map<string, MethodInfo>()
  readonly methodsByName = new Map<string, MethodInfo[]>()
  readonly statements = new Map<string, Statement>()
  readonly namespaces = new Map<string, string>()
  /** Reusable parts of mapper files, by namespace and ID. */
  readonly fragments = new Map<string, string>()
  /** Everything in mapper files that has an ID, by its key. */
  readonly mapperElements = new Map<string, MapperElement & { file: string }>()
  /** Classes that share a fully qualified name. */
  readonly duplicates: ClassInfo[][] = []

  private readonly byFqn = new Map<string, ClassInfo[]>()
  private readonly bySimple = new Map<string, ClassInfo[]>()
  private readonly implementers = new Map<ClassInfo, ClassInfo[]>()
  /** Types whose implementation is written when the project is built, and what they extend. */
  private readonly generated = new Set<ClassInfo>()
  private readonly resolveCache = new Map<ClassInfo, Map<string, Resolved>>()
  private readonly superCache = new Map<ClassInfo, RType[]>()
  /** Simple names of classes that are in another class. */
  private readonly nested = new Set<string>()
  /** By class and name: the methods, with the type through which the class has them. */
  private readonly methodsOf = new Map<ClassInfo, Map<string, { through: RType | null; own: MethodInfo[] }[]>>()
  private readonly roleCache = new Map<ClassInfo, Role>()
  private readonly annotationTypes = new Map<string, ClassInfo[]>()
  private readonly constantArgs = new Map<AnnotationData, AnnotationData>()
  private readonly projectPrefixes: string[]
  private plusEntities?: Set<ClassInfo>
  private primaries?: ClassInfo[]
  private places?: { types: Set<ClassInfo>; beans: Map<ClassInfo, MethodInfo[]> }

  constructor(
    files: JavaFileData[],
    readonly mappers: MapperFileData[],
  ) {
    for (const unit of files) for (const c of unit.classes) this.addClass(c, unit)
    for (const same of this.byFqn.values()) if (same.length > 1) this.duplicates.push(same)
    for (const m of mappers) {
      if (!this.namespaces.has(m.namespace)) this.namespaces.set(m.namespace, m.file)
      for (const [id, sql] of m.fragments) if (!this.fragments.has(`${m.namespace}.${id}`)) this.fragments.set(`${m.namespace}.${id}`, sql)
      for (const e of m.elements) if (!this.mapperElements.has(e.key)) this.mapperElements.set(e.key, { ...e, file: m.file })
      for (const s of m.statements) {
        const key = `${m.namespace}#${s.id}`
        if (!this.statements.has(key)) this.statements.set(key, { ...s, file: m.file, namespace: m.namespace })
      }
    }
    this.projectPrefixes = projectPrefixes(this.classes)
    for (const cls of this.classes) {
      if (isConverter(cls)) for (const t of this.lineage(selfType(cls))) if (t.cls) this.generated.add(t.cls)
      if (cls.kind === 'interface' || cls.kind === 'annotation') continue
      for (const s of this.supertypes(cls)) if (s.cls) push(this.implementers, s.cls, cls)
    }
  }

  private addClass(data: ClassData, unit: JavaFileData): void {
    const same = this.byFqn.get(data.fqn)
    const id = same ? `${data.fqn}@${sourceRoot(unit)}` : data.fqn
    const cls: ClassInfo = { ...data, id, file: unit.file, unit, methods: [] }
    cls.methods = data.methods.map((m) => ({ ...m, owner: cls, file: unit.file, id: `${id}#${m.name}(${m.params.map((p) => simpleTypeName(p.type)).join(',')})` }))
    this.classes.push(cls)
    this.classById.set(id, cls)
    push(this.byFqn, data.fqn, cls)
    push(this.bySimple, data.name, cls)
    if (data.outer) this.nested.add(data.name)
    if (cls.kind === 'annotation') push(this.annotationTypes, cls.name, cls)
    for (const m of cls.methods) {
      this.methodById.set(m.id, m)
      push(this.methodsByName, m.name, m)
    }
  }

  // --- names -------------------------------------------------------------------------------------

  /** Resolves a class name as the Java compiler would, from the point of view of `from`. */
  resolveName(name: string, from: ClassInfo): Resolved {
    let cache = this.resolveCache.get(from)
    if (!cache) {
      this.resolveCache.set(from, (cache = new Map()))
      // Looking up a name asks for the supertypes. Work them out first: halfway through a lookup, the name that
      // is being looked up would be missing from their type arguments, and stay missing.
      this.supertypes(from)
    }
    const hit = cache.get(name)
    if (hit) return hit
    cache.set(name, { cls: null }) // breaks cycles through inherited nested types
    const result = this.lookupName(name, from)
    cache.set(name, result)
    return result
  }

  private lookupName(name: string, from: ClassInfo): Resolved {
    const dot = name.indexOf('.')
    if (dot > 0) {
      const head = this.resolveName(name.slice(0, dot), from)
      const nested = head.cls && this.pick(`${head.cls.fqn}${name.slice(dot)}`, from)
      if (nested?.cls) return nested
      const full = this.pick(name, from)
      return full.cls ? full : { cls: null, fqn: head.fqn ? head.fqn + name.slice(dot) : name }
    }
    for (let c: ClassInfo | undefined = from; c; c = this.outerOf(c)) {
      if (c.name === name) return { cls: c }
      if (!this.nested.has(name)) continue
      const nested = this.pick(`${c.fqn}.${name}`, from)
      if (nested.cls) return nested
      for (const s of this.supertypes(c)) {
        const inherited = s.cls && this.pick(`${s.cls.fqn}.${name}`, from)
        if (inherited?.cls) return inherited
      }
    }
    const { imports, stars, statics, staticStars, pkg } = from.unit
    const imported = imports.get(name)
    if (imported) {
      const r = this.pick(imported, from)
      return r.cls ? r : { cls: null, fqn: imported }
    }
    // A static import also brings in static nested types.
    const holder = statics.get(name)
    const nestedImport = holder ? this.pick(`${holder}.${name}`, from) : null
    if (nestedImport?.cls) return nestedImport
    const local = this.pick(pkg ? `${pkg}.${name}` : name, from)
    if (local.cls) return local
    const found = [...stars, ...staticStars].map((s) => this.pick(`${s}.${name}`, from)).filter((r) => r.cls)
    const [first] = found
    if (!first) return { cls: null }
    if (found.length === 1) return first
    return { cls: first.cls, candidates: found.flatMap((r) => r.cls ?? []) }
  }

  /** Several modules may hold a class with the same FQN: take the one closest to the referring file. */
  private pick(fqn: string, from: ClassInfo): Resolved {
    const all = this.byFqn.get(fqn)
    if (!all?.[0]) return { cls: null }
    if (all.length === 1) return { cls: all[0] }
    const near = (c: ClassInfo): number => commonLength(c.file.split('/'), from.file.split('/'))
    const best = Math.max(...all.map(near))
    const closest = all.filter((c) => near(c) === best)
    return closest.length === 1 ? { cls: closest[0] ?? null } : { cls: closest[0] ?? null, candidates: closest }
  }

  outerOf(cls: ClassInfo): ClassInfo | undefined {
    return cls.outer ? this.byFqn.get(cls.outer)?.find((c) => c.unit === cls.unit) : undefined
  }

  resolveType(text: string | TypeText, from: ClassInfo, method?: MethodInfo, bindings?: Map<string, RType>): RType {
    const t = typeof text === 'string' ? parseType(text) : text
    const bound = bindings?.get(t.name)
    const wildcard = t.wildcard ? { wildcard: t.wildcard } : {}
    if (bound) return t.dims || t.wildcard ? { ...bound, ...wildcard, dims: bound.dims + t.dims } : bound
    const args = t.args.map((a) => this.resolveType(a, from, method, bindings))
    if (from.typeParams.includes(t.name) || method?.typeParams.includes(t.name)) return { base: t.base, cls: null, args, dims: t.dims, ...wildcard, typeVar: true }
    return { base: t.base, args, dims: t.dims, ...wildcard, ...this.resolveName(t.name, from) }
  }

  /** The type that a type parameter of a method, or of a class around it, has to extend. */
  boundOf(name: string, m: MethodInfo): RType | null {
    const bound = (of: { bounds?: Map<string, string> }, from: ClassInfo, method?: MethodInfo): RType | null => {
      const text = of.bounds?.get(name)
      return text ? this.resolveType(text, from, method) : null
    }
    if (m.typeParams.includes(name)) return bound(m, m.owner, m)
    for (let c: ClassInfo | undefined = m.owner; c; c = this.outerOf(c)) {
      if (c.typeParams.includes(name)) return bound(c, c)
    }
    return null
  }

  /** A type we expected to have the source of: imported from the project's own packages. */
  isMissing(t: RType): boolean {
    return !t.cls && !!t.fqn && this.projectPrefixes.some((p) => t.fqn?.startsWith(`${p}.`))
  }

  /** Classes for a simple or fully qualified name given by a person or an agent. */
  classesNamed(name: string): ClassInfo[] {
    const byId = this.classById.get(name)
    if (byId) return [byId]
    const simple = name.slice(name.lastIndexOf('.') + 1)
    return this.byFqn.get(name) ?? (this.bySimple.get(simple) ?? []).filter((c) => simple === name || c.fqn.endsWith(`.${name}`))
  }

  // --- hierarchy ---------------------------------------------------------------------------------

  /** Every supertype, nearest first, with type arguments expressed in terms of the class itself. */
  supertypes(cls: ClassInfo): RType[] {
    const hit = this.superCache.get(cls)
    if (hit) return hit
    this.superCache.set(cls, [])
    const out: RType[] = []
    const seen = new Set<ClassInfo>([cls])
    const add = (c: ClassInfo, bindings?: Map<string, RType>): void => {
      for (const text of [...(c.superclass ? [c.superclass] : []), ...c.interfaces]) {
        const t = this.resolveType(text, c, undefined, bindings)
        out.push(t)
        if (!t.cls || seen.has(t.cls)) continue
        seen.add(t.cls)
        add(t.cls, bindingsOf(t))
      }
    }
    add(cls)
    this.superCache.set(cls, out)
    return out
  }

  /** The type itself and its supertypes that have source, with the type arguments of `t` filled in. */
  lineage(t: RType): RType[] {
    if (!t.cls) return []
    const bindings = bindingsOf(t)
    const out = [t]
    for (const s of this.supertypes(t.cls)) if (s.cls && !out.some((o) => o.cls === s.cls)) out.push(substitute(s, bindings))
    return out
  }

  /** The methods that a type and what it extends have under a name, with its type arguments filled in. */
  methodsIn(t: RType, name: string): { method: MethodInfo; bindings: Map<string, RType> | undefined }[] {
    if (!t.cls) return []
    let all = this.methodsOf.get(t.cls)
    if (!all) {
      this.methodsOf.set(t.cls, (all = new Map()))
      for (const s of this.lineage(selfType(t.cls))) {
        for (const [key, own] of Map.groupBy(s.cls?.methods ?? [], (m) => m.name)) push(all, key, { through: s.cls === t.cls ? null : s, own })
      }
    }
    const outer = bindingsOf(t)
    return (all.get(name) ?? []).flatMap(({ through, own }) => {
      const bindings = bindingsOf(through ? substitute(through, outer) : t)
      return own.map((method) => ({ method, bindings }))
    })
  }

  /** What a type inherits from MyBatis-Plus, if anything. */
  plus(t: RType): Plus | null {
    return plusOf(this.libraryTypes(t), t.cls ? t : undefined)
  }

  /** The types without source that a type is or extends, with its type arguments filled in. */
  libraryTypes(t: RType): RType[] {
    if (!t.cls) return [t]
    const bindings = bindingsOf(t)
    return this.supertypes(t.cls).filter((s) => !s.cls).map((s) => substitute(s, bindings))
  }

  /** Classes that stand for a table because a mapper or a service of MyBatis-Plus says so. */
  isPlusEntity(cls: ClassInfo): boolean {
    if (!this.plusEntities) {
      this.plusEntities = new Set()
      for (const c of this.classes) {
        const entity = this.plus(selfType(c))?.entity?.cls
        if (entity) this.plusEntities.add(entity)
      }
    }
    return this.plusEntities.has(cls)
  }

  implementersOf(cls: ClassInfo): ClassInfo[] {
    return this.implementers.get(cls) ?? []
  }

  isSubclass(cls: ClassInfo, of: ClassInfo): boolean {
    return cls === of || this.supertypes(cls).some((s) => s.cls === of)
  }

  fieldType(cls: ClassInfo, name: string, within?: RType): RType | null {
    const t = this.fieldOwner(cls, name, within)
    return t?.cls ? this.resolveType(t.cls.fields.get(name) ?? '', t.cls, undefined, bindingsOf(t)) : null
  }

  /** The class that declares a field: the class itself, one it extends or one around it. `within` is the class with its type arguments, if they are known. */
  fieldOwner(cls: ClassInfo, name: string, within?: RType): RType | undefined {
    for (let c: ClassInfo | undefined = cls; c; c = this.outerOf(c)) {
      const owner = this.lineage(c === cls && within ? within : selfType(c)).find((t) => t.cls?.fields.has(name))
      if (owner) return owner
    }
    return undefined
  }

  /** The two cannot be the same type argument. A bound, or a type that was inferred, may name a supertype, so related classes can. */
  conflicts(a: RType, b: RType): boolean {
    if ([a, b].some((t) => t.typeVar || t.candidates || t.base === '?' || (!t.cls && SUPERTYPES_OF_ANYTHING.has(t.base)))) return false
    if (a.dims !== b.dims) return true
    if (a.cls && b.cls && a.cls !== b.cls) return !this.isSubclass(a.cls, b.cls) && !this.isSubclass(b.cls, a.cls)
    if (a.base !== b.base) return !a.wildcard && !b.wildcard
    return a.args.length === b.args.length && a.args.some((x, i) => this.conflicts(x, b.args[i] as RType))
  }

  // --- implementations without a class ---------------------------------------------------------------

  /** Whether an anonymous class or a lambda implements it somewhere. What that calls belongs to the method it is written in. */
  isInPlace(cls: ClassInfo): boolean {
    return this.inPlace().types.has(cls)
  }

  /** The @Bean methods that write the implementation of an interface themselves. */
  beansInPlace(cls: ClassInfo): MethodInfo[] {
    return this.inPlace().beans.get(cls) ?? []
  }

  private inPlace(): { types: Set<ClassInfo>; beans: Map<ClassInfo, MethodInfo[]> } {
    if (this.places) return this.places
    const places = (this.places = { types: new Set<ClassInfo>(), beans: new Map<ClassInfo, MethodInfo[]>() })
    const typesOf = (cls: ClassInfo, { types, given }: InPlace): Set<ClassInfo> => {
      const out = new Set<ClassInfo>()
      const add = (type: string | undefined, from: ClassInfo): void => {
        const t = type ? this.resolveType(type, from).cls : null
        if (t) for (const { cls: c } of this.lineage(selfType(t))) if (c) out.add(c)
      }
      for (const type of types) add(type, cls)
      for (const [type, argc, pos] of given) {
        const made = type === 'this' ? cls : type === 'super' ? cls.superclass && this.resolveType(cls.superclass, cls).cls : this.resolveType(type, cls).cls
        if (!made) continue
        const constructors = made.methods.filter((m) => m.name === '<init>' && m.params.length === argc)
        for (const m of constructors) add(m.params[pos]?.type, made)
        // The one of a record, or one that Lombok writes, takes the fields in their order.
        if (!constructors.length) add([...made.fields.values()][pos], made)
      }
      return out
    }
    for (const cls of this.classes) {
      if (cls.inPlace) for (const c of typesOf(cls, cls.inPlace)) places.types.add(c)
      for (const m of cls.methods) {
        if (!m.inPlace) continue
        const types = typesOf(cls, m.inPlace)
        for (const c of types) places.types.add(c)
        const made = m.annotations.some((a) => a.name === 'Bean') ? this.resolveType(m.ret, cls, m).cls : null
        if (made && types.has(made)) push(places.beans, made, m)
      }
    }
    return places
  }

  // --- beans -------------------------------------------------------------------------------------

  /** Spring makes one of these and puts it where its type is asked for. */
  isBean(cls: ClassInfo): boolean {
    return this.hasAnnotation(cls, ...STEREOTYPES)
  }

  /** Null for a field that Spring does not fill. */
  injection(cls: ClassInfo, field: string): Injection | null {
    const asked = cls.injected?.get(field)
    const filled = cls.methods.filter((m) => m.name === '<init>').flatMap((m) => m.params.filter((p) => p.name === field))
    const generated = this.hasAnnotation(cls, 'RequiredArgsConstructor', 'AllArgsConstructor', 'Data', 'Value')
    const bean = asked?.bean ?? filled.find((p) => p.bean)?.bean
    if (bean) {
      const text = this.withConstants(bean, cls)
      // A name that cannot be read is still a name, so nothing else decides.
      return PLAIN.test(text) ? { owner: cls, bean: text.slice(1, -1) } : { owner: cls, bean: '' }
    }
    const own = this.isBean(cls)
    if (asked || (own && (filled.length || generated))) return { owner: cls, name: field, ...(asked?.resource ? { resource: true } : {}) }
    // A base class is filled through its subclasses, under names of their own.
    return filled.length && this.implementersOf(cls).some((c) => this.isBean(c)) ? { owner: cls } : null
  }

  /** The class whose bean Spring puts into a field when several could be meant, as far as the source decides it. */
  chosenBean(among: ClassInfo[], { owner, bean, name, resource }: Injection): ClassInfo | undefined {
    const named = (n: string): ClassInfo[] => among.filter((c) => this.isBean(c) && this.beanName(c) === n)
    const only = (list: ClassInfo[]): ClassInfo | undefined => (list.length === 1 ? list[0] : undefined)
    if (bean !== undefined) return only(named(bean))
    const primary = among.filter((c) => this.hasAnnotation(c, 'Primary'))
    const byName = name ? named(name) : []
    const first = resource && byName.length > 0
    const chosen = only(primary.length && !first ? primary : byName)
    if (!chosen || (!first && this.primaryMade().some((made) => this.isSubclass(chosen, made) || among.includes(made)))) return undefined
    // An application may be built without the module of the bean, and then gets one of the others.
    const root = sourceRoot(chosen.unit)
    if (root !== sourceRoot(owner.unit) && among.some((c) => sourceRoot(c.unit) !== root)) return undefined
    // One that is only there under some settings leaves the others for the rest.
    return !this.effectiveAnnotations(chosen.annotations, chosen).some((a) => /^(?:Conditional|Profile$)/.test(a.name)) ? chosen : undefined
  }

  /** Types of the primary beans that methods make. */
  private primaryMade(): ClassInfo[] {
    return (this.primaries ??= this.classes.flatMap((cls) =>
      cls.methods.filter((m) => m.annotations.some((a) => a.name === 'Primary')).flatMap((m) => this.resolveType(m.ret, cls, m).cls ?? []),
    ))
  }

  private beanName(cls: ClassInfo): string {
    for (const a of cls.annotations) {
      const [given] = STEREOTYPES.includes(a.name) ? (a.args.value ?? []) : []
      const text = given && this.withConstants(given, cls)
      if (text && text !== '""') return text.replace(/^"|"$/g, '')
    }
    return /^[A-Z]{2}/.test(cls.name) ? cls.name : cls.name.charAt(0).toLowerCase() + cls.name.slice(1)
  }

  /** The names of the bean that a method makes. */
  beanNames(m: MethodInfo): string[] {
    const args = this.effectiveAnnotations(m.annotations, m.owner).find((a) => a.name === 'Bean')?.args
    const given = (args?.name ?? args?.value ?? []).map((n) => n.replace(/"/g, ''))
    return given.length ? given : [m.name]
  }

  /** The bean that a parameter asks for by name. */
  askedBean(p: { bean?: string }, from: ClassInfo): string | undefined {
    return p.bean === undefined ? undefined : this.withConstants(p.bean, from).replace(/"/g, '')
  }

  /** The source text of an annotation value, with constants replaced by their text: `Api.BASE + "/x"` as `"/api/x"`. */
  withConstants(raw: string, from: ClassInfo): string {
    if (PLAIN.test(raw) || !CONSTANT_EXPRESSION.test(raw)) return raw
    const text = this.constantText(raw, from, 0)
    return text === null ? raw : `"${text}"`
  }

  /** The text, with its escapes as in the source, or null when a part of it is unknown. */
  private constantText(raw: string, from: ClassInfo, depth: number): string | null {
    // Constants that refer to each other do not compile, but may be found while someone edits them.
    if (depth > 10 || raw.includes('"""') || !CONSTANT_EXPRESSION.test(raw)) return null
    let out = ''
    for (const [part] of raw.matchAll(CONSTANT_PART)) {
      if (part.startsWith('"')) out += part.slice(1, -1)
      else {
        const found = this.constant(part.replace(/\s+/g, ''), from)
        const text = found && this.constantText(found.raw, found.owner, depth + 1)
        if (text === null) return null
        out += text
      }
    }
    return out
  }

  /**
   * The SQL an expression gives: literals, text blocks and constants joined with "+". A part that is not
   * known becomes "${name}", which is how MyBatis writes a part that is put in while the program runs.
   */
  sqlText(raw: string, from: ClassInfo, depth = 0, unknown = (name: string): string => `\${${name}}`): string {
    let out = ''
    for (const [part, block, line] of raw.matchAll(SQL_PART)) {
      if (block !== undefined) out += unescape(block)
      else if (line !== undefined) out += unescape(line)
      else {
        const found = depth < 10 ? this.constant(part.replace(/\s+/g, ''), from) : null
        out += found ? this.sqlText(found.raw, found.owner, depth + 1, unknown) : unknown(part)
      }
      if (out.length > MAX_SQL) return ''
    }
    return out.replaceAll(CONFIGURED, '${')
  }

  /** The same as `valueText`, or null when a part of it is known only while the program runs. */
  configuredText(raw: string, from: ClassInfo, writtenIn: 'code' | 'annotation' = 'code'): string | null {
    let known = true
    const text = this.valueText(raw, from, () => (known = false))
    // A variable that is not known is kept as "${name}", see extract-java. In an annotation that is the configuration.
    return known && (writtenIn === 'annotation' || !raw.includes('${')) ? placeholders(text) : null
  }

  /** A text in which a field that Spring fills from the configuration stands for what it looks up: "${shop.url}/items". */
  valueText(raw: string, from: ClassInfo, onUnknown?: () => void): string {
    const text = this.sqlText(raw, from, 0, (part) => {
      const name = part.replace(/\s+/g, '').replace(/^this\./, '')
      const owner = PLAIN_NAME.test(name) ? this.fieldOwner(from, name)?.cls : undefined
      const value = owner?.values?.get(name)
      if (owner && value !== undefined) return placeholders(this.sqlText(value, owner))
      onUnknown?.()
      return `\${${part}}`
    })
    return raw.includes(CONFIGURED) ? placeholders(text) : text
  }

  private constant(name: string, from: ClassInfo): { raw: string; owner: ClassInfo } | null {
    const dot = name.lastIndexOf('.')
    const own = name.slice(dot + 1)
    const within = (cls: ClassInfo | null | undefined): { raw: string; owner: ClassInfo } | null => {
      for (const { cls: owner } of cls ? this.lineage(selfType(cls)) : []) {
        const raw = owner?.constants.get(own)
        if (owner && raw !== undefined) return { raw, owner }
      }
      return null
    }
    if (dot > 0) return within(this.resolveName(name.slice(0, dot), from).cls)
    for (let c: ClassInfo | undefined = from; c; c = this.outerOf(c)) {
      const found = within(c)
      if (found) return found
    }
    const { statics, staticStars } = from.unit
    const holder = statics.get(own)
    for (const owner of holder ? [holder] : staticStars) {
      const found = within(this.pick(owner, from).cls)
      if (found) return found
    }
    return null
  }

  // --- annotations and roles -----------------------------------------------------------------------

  /** The annotations themselves plus the ones they are composed of (meta-annotations defined in the project). */
  effectiveAnnotations(annotations: AnnotationData[], from: ClassInfo): AnnotationData[] {
    const out: AnnotationData[] = []
    const seen = new Set<string>()
    const add = (list: AnnotationData[], context: ClassInfo): void => {
      for (const a of list) {
        const definition = this.annotationTypes.has(a.name) ? this.resolveName(a.name, context).cls : null
        const key = definition?.id ?? a.name
        if (definition && seen.has(key)) continue
        seen.add(key)
        const known = this.withConstantArgs(a, context)
        out.push(known)
        if (definition) add(definition.annotations.map((meta) => applyAliases(meta, known, definition)), definition)
      }
    }
    add(annotations, from)
    return out
  }

  /** An annotation is asked for many times, and always means the same: its names are looked up from where it is written. */
  private withConstantArgs(a: AnnotationData, from: ClassInfo): AnnotationData {
    let known = this.constantArgs.get(a)
    if (!known) this.constantArgs.set(a, (known = this.replaceConstants(a, from)))
    return known
  }

  private replaceConstants(a: AnnotationData, from: ClassInfo): AnnotationData {
    let args = a.args
    for (const [key, values] of Object.entries(a.args)) {
      const known = values.map((v) => this.withConstants(v, from))
      if (known.some((v, i) => v !== values[i])) args = { ...args, [key]: known }
    }
    return args === a.args ? a : { ...a, args }
  }

  /** Whether a method runs in a transaction, and what is set for it: "readOnly", "REQUIRES_NEW". */
  transaction(m: MethodInfo): string | undefined {
    if (m.fixed || !m.hasBody) return undefined
    const find = (list: AnnotationData[], from: ClassInfo): AnnotationData | undefined => this.effectiveAnnotations(list, from).find((a) => a.name === 'Transactional')
    let found = find(m.annotations, m.owner)
    // The annotation of a class counts for those that extend it as well.
    if (m.name !== '<init>') for (const { cls } of this.lineage(selfType(m.owner))) if (cls && cls.kind !== 'interface') found ??= find(cls.annotations, cls)
    if (!found) return undefined
    const [set = ''] = found.args.propagation ?? found.args.value ?? []
    // Of Spring, "value" is the name of a transaction manager.
    const propagation = set.startsWith('"') ? undefined : /\b[A-Z_]{4,}\b/.exec(set)?.[0]
    return [found.args.readOnly?.[0] === 'true' && 'readOnly', propagation !== 'REQUIRED' && propagation].filter(Boolean).join(', ')
  }

  hasAnnotation(cls: ClassInfo, ...names: string[]): boolean {
    return this.effectiveAnnotations(cls.annotations, cls).some((a) => names.includes(a.name))
  }

  /** Lombok adds a `log` field that has no declaration in the source. */
  hasGeneratedLogger(cls: ClassInfo): boolean {
    for (let c: ClassInfo | undefined = cls; c; c = this.outerOf(c)) if (c.annotations.some((a) => LOGGER_ANNOTATIONS.has(a.name))) return true
    return false
  }

  /** The entity a Spring Data repository manages, or null when the class is not a repository. */
  repositoryEntity(cls: ClassInfo): RType | null {
    if (cls.kind !== 'interface') return null
    const base = this.supertypes(cls).find((s) => !s.cls && REPOSITORY_BASES.has(s.base))
    return base ? (base.args[0] ?? libraryType('?')) : null
  }

  /** MapStruct writes the class: it converts objects and does nothing else. */
  isGenerated(cls: ClassInfo): boolean {
    return this.generated.has(cls)
  }

  role(cls: ClassInfo): Role {
    let r = this.roleCache.get(cls)
    if (!r) this.roleCache.set(cls, (r = this.computeRole(cls)))
    return r
  }

  private computeRole(cls: ClassInfo): Role {
    const has = (...names: string[]): boolean => this.hasAnnotation(cls, ...names)
    if (has('RestController', 'Controller')) return 'controller'
    if (isClient(this, cls) && (has('FeignClient') || !this.implementersOf(cls).length)) return 'external'
    if (cls.kind === 'interface' && ((has('Mapper') && !isConverter(cls)) || this.namespaces.has(cls.fqn) || cls.methods.some((m) => m.annotations.some((a) => SQL_ANNOTATIONS[a.name])))) return 'mapper'
    if (cls.kind === 'interface' && this.plus(selfType(cls))?.kind === 'mapper') return 'mapper'
    if (this.repositoryEntity(cls)) return 'repository'
    if (has('Entity', 'Table', 'TableName', 'Document', 'RedisHash', 'MappedSuperclass')) return 'entity'
    if (has('Service')) return 'service'
    if (has('Repository')) return 'dao'
    if (has('Component', 'Configuration')) return 'component'
    if (this.isPlusEntity(cls)) return 'entity'
    return 'class'
  }
}

const PLAIN_NAME = /^[\w$]+$/
/** "${shop.url:http://localhost}" without what holds when nothing is configured. */
export const placeholders = (text: string): string => text.replace(/\$\{([^{}:]+):[^{}]*\}/g, '${$1}')

/** For MapStruct, which has an annotation of the same name as MyBatis. */
const isConverter = (cls: ClassInfo): boolean =>
  cls.annotations.some((a) => a.name === 'Mapper') && (cls.unit.imports.get('Mapper') === 'org.mapstruct.Mapper' || cls.unit.stars.includes('org.mapstruct'))

export const selfType = (cls: ClassInfo): RType => ({
  base: cls.name,
  cls,
  args: cls.typeParams.map((p) => ({ base: p, cls: null, args: [], dims: 0, typeVar: true })),
  dims: 0,
})

/** Type parameter name to type argument for the class of `t`. */
export function bindingsOf(t: RType): Map<string, RType> | undefined {
  if (!t.cls || !t.cls.typeParams.length || !t.args.length) return undefined
  const map = new Map<string, RType>()
  t.cls.typeParams.forEach((p, i) => {
    const a = t.args[i]
    if (a) map.set(p, a)
  })
  return map
}

function substitute(t: RType, bindings: Map<string, RType> | undefined): RType {
  if (!bindings) return t
  if (t.typeVar) {
    const bound = bindings.get(t.base)
    return bound ? (t.wildcard ? { ...bound, wildcard: true } : bound) : t
  }
  return t.args.length ? { ...t, args: t.args.map((a) => substitute(a, bindings)) } : t
}

/** Carries attributes given to a composed annotation over to its meta-annotation (Spring's @AliasFor). */
function applyAliases(meta: AnnotationData, used: AnnotationData, definition: ClassInfo): AnnotationData {
  const args = { ...meta.args }
  for (const [key, value] of Object.entries(used.args)) {
    const alias = definition.methods.find((m) => m.name === key)?.annotations.find((a) => a.name === 'AliasFor')
    if (!alias) continue
    const target = alias.args.annotation?.[0]?.replace(/\.class$/, '').split('.').pop()
    if (!target || target !== meta.name) continue
    const attribute = (alias.args.attribute ?? alias.args.value)?.[0]?.replace(/"/g, '') ?? key
    args[attribute] = value
  }
  return { name: meta.name, args, line: used.line }
}

/** The folder that the packages of a file start in: one for each module of a project. */
export function sourceRoot(unit: JavaFileData): string {
  const dir = unit.file.split('/').slice(0, -1).join('/')
  const pkg = unit.pkg.replace(/\./g, '/')
  return pkg && dir.endsWith(pkg) ? dir.slice(0, -pkg.length).replace(/\/$/, '') : dir
}

function commonLength(a: string[], b: string[]): number {
  let i = 0
  while (i < a.length && a[i] === b[i]) i++
  return i
}

/** Packages that a project may add a class to, to replace one of the library. */
const LIBRARY_PACKAGES = /^(?:java|javax|jakarta|org\.springframework|org\.apache|org\.hibernate|org\.mybatis|com\.baomidou|io\.grpc|io\.netty)(?:\.|$)/

/** The project's own package roots, to tell "ours but not parsed" from library types. */
function projectPrefixes(classes: ClassInfo[]): string[] {
  const names = [...new Set(classes.map((c) => c.unit.pkg).filter(Boolean))]
  const own = names.filter((p) => !LIBRARY_PACKAGES.test(p))
  const packages = (own.length ? own : names).map((p) => p.split('.'))
  const [first] = packages
  if (!first) return []
  const common = packages.reduce((prefix, p) => prefix.slice(0, commonLength(prefix, p)), first)
  if (common.length >= 2) return [common.join('.')]
  return [...new Set(packages.filter((p) => p.length >= 3).map((p) => p.slice(0, 3).join('.')))]
}
