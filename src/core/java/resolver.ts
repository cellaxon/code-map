import type { SqlTable } from '../sql-tables'
import { isPublishing, Listeners } from './events'
import type { CallData, Expr } from './model'
import { chainOperation, chainType, isChain, isPlusClass, isPlusType, isWrapper, plusOperation, plusResult, startsChain, type Plus } from './mybatis-plus'
import { FLUENT_CLIENTS, FLUENT_METHOD, httpMethodIn, REQUEST, sender, type Way } from './outgoing'
import { Queries } from './querydsl'
import { bindingsOf, libraryType, REPOSITORY_BASES, selfType, signatureOf, sourceRoot, SUPERTYPES_OF_ANYTHING, type ClassInfo, type Injection, type MethodInfo, type Program, type RType } from './program'

const JDBC_TYPES = new Set(['JdbcTemplate', 'NamedParameterJdbcTemplate', 'JdbcClient', 'EntityManager', 'SqlSession', 'SqlSessionTemplate'])
const JDBC_READ = /^(query|find|get|select|createQuery|createNativeQuery)/
/** EntityManager methods that take an entity or its class. */
const ENTITY_CALLS = new Set(['persist', 'merge', 'remove', 'refresh', 'lock', 'find', 'getReference'])
/** What Spring Data offers for stores without SQL. */
const STORES = /^(?:Reactive)?(?:Mongo|Elasticsearch(?:Rest)?)(?:Template|Operations)$/
const STORE_WRITE = /^(?:save|insert|update|upsert|remove|delete|findAnd|replace|bulk|index$)/
const STORE_READ = /^(?:find|get$|multiGet|query|search|stream|scroll|count|exists|aggregate|distinct|estimated)/
/** Methods a repository or a mapper can have; the others called in a default method belong to something else. */
const OBJECT_METHODS = new Set(['getClass', 'hashCode', 'equals', 'toString'])
const REPOSITORY_METHOD = /^(find|get|query|search|stream|count|exists|read|select|list|page|save|delete|remove|insert|update|flush)(?!Class$)/
export const WRITE_NAME = /^(save|delete|remove|insert|update|persist|merge|create|add|modify|batchUpdate|execute|flush)/

const CONTAINERS = new Set([
  'List', 'ArrayList', 'LinkedList', 'Set', 'HashSet', 'LinkedHashSet', 'SortedSet', 'TreeSet', 'Collection', 'Iterable', 'Iterator', 'Queue', 'Deque',
  'Stream', 'Optional', 'Page', 'Slice', 'Flux', 'Mono', 'ResponseEntity', 'HttpEntity', 'CompletableFuture', 'Future', 'Supplier', 'ObjectProvider',
  'Callable', 'AtomicReference', 'ThreadLocal', 'WeakReference', 'SoftReference',
])
/** Containers of at most one element. */
const SINGLE = new Set(['Optional', 'Mono', 'ResponseEntity', 'HttpEntity', 'CompletableFuture', 'Future', 'Supplier', 'ObjectProvider', 'Callable', 'AtomicReference', 'ThreadLocal', 'WeakReference', 'SoftReference'])
const MAPS = new Set(['Map', 'HashMap', 'LinkedHashMap', 'TreeMap', 'SortedMap', 'ConcurrentHashMap', 'ConcurrentMap', 'EnumMap'])
const TO_ELEMENT = new Set([
  'get', 'getFirst', 'getLast', 'orElse', 'orElseGet', 'orElseThrow', 'next', 'getBody', 'remove', 'poll', 'pop', 'join', 'block', 'getIfAvailable', 'getObject', 'call', 'peekFirst', 'peekLast', 'element',
])
const TO_SAME = new Set(['filter', 'sorted', 'distinct', 'limit', 'skip', 'peek', 'or', 'takeWhile', 'dropWhile', 'subList', 'onErrorResume', 'switchIfEmpty'])
const TO_OPTIONAL = new Set(['findFirst', 'findAny', 'min', 'max', 'reduce'])
const TO_LIST = new Set(['toList', 'getContent', 'getRecords', 'reversed'])
/** Methods that hand back what they are given. */
const TO_ARGUMENT = /^(?:requireNonNull|requireNonNullElse|requireNonNullElseGet|checkNotNull|copyOf|unmodifiable\w+|synchronized\w+|defaultIfNull|firstNonNull)$/
const HELPERS = new Set(['Objects', 'Preconditions', 'Collections', 'List', 'Set', 'Map', 'ObjectUtils', 'MoreObjects', 'ImmutableList', 'ImmutableSet', 'ImmutableMap'])
const TEXT_BUILDERS = new Set(['StringBuilder', 'StringBuffer'])
/** Library methods that are told with an argument, such as Order.class, what to return, and what they put it in. */
const BY_CLASS: Record<string, string> = Object.assign(Object.create(null) as Record<string, string>, {
  ...Object.fromEntries(['readValue', 'convertValue', 'treeToValue', 'fromJson', 'toBean', 'toJavaObject', 'parseObject', 'getBean', 'unwrap', 'getForObject', 'postForObject', 'patchForObject', 'queryForObject', 'getObject', 'body', 'copyProperties'].map((n) => [n, ''])),
  ...Object.fromEntries(['parseArray', 'copyToList', 'queryForList'].map((n) => [n, 'List'])),
  ...Object.fromEntries(['getForEntity', 'postForEntity', 'exchange', 'toEntity'].map((n) => [n, 'ResponseEntity'])),
  getBeansOfType: 'Map',
  getBeanProvider: 'ObjectProvider',
  bodyToMono: 'Mono',
  bodyToFlux: 'Flux',
})
/** What stands for a type in an argument: Order.class, new TypeReference<List<Order>>() {}. */
/** Factories that run what they are given, and hold its result. */
const RUNS = new Set(['supplyAsync', 'fromCallable', 'fromSupplier', 'withInitial'])
const FUNCTIONS = new Set(['Function', 'BiFunction', 'UnaryOperator', 'BinaryOperator'])
/** Interfaces of libraries whose last type argument is what they return. */
const RETURNING = new Set([...FUNCTIONS, 'Supplier', 'Callable', 'TransactionCallback', 'PrivilegedAction'])
/** What the parameters of a lambda given to one of these are depends on the call around it. */
const WITHIN_CALL = new Set(['Collectors', 'Comparator'])
const TYPE_TOKENS = new Set(['Class', 'TypeReference', 'ParameterizedTypeReference', 'TypeToken', 'TypeRef'])
const FACTORIES = new Set(['of', 'ofNullable', 'asList', 'ok', 'body', 'just', 'singletonList', 'completedFuture'])

/** What Lombok's builder() returns: every method but build() returns the builder. */
const BUILDER = '$Builder'

const NUMERIC = ['byte', 'short', 'char', 'int', 'long', 'float', 'double']
const BOXED: Record<string, string> = {
  Byte: 'byte', Short: 'short', Character: 'char', Integer: 'int', Long: 'long', Float: 'float', Double: 'double', Boolean: 'boolean',
}
const SCALARS = new Set([...NUMERIC, 'boolean', 'String'])
const VAGUE_EVENTS = new Set(['Object', 'ApplicationEvent', 'Serializable'])

export type Terminal =
  | { kind: 'jdbc'; api: string; op: 'read' | 'write' | 'unknown'; sql?: string; entity?: ClassInfo; builtIn?: true; /** It runs a query of QueryDSL, or hands one to a method that does (`run` is what that calls). */ query?: true; run?: string; uses?: SqlTable[] }
  /** The type belongs to the project's packages but its source was not found. */
  | { kind: 'missing'; type: string; fqn: string }
  /** `op` is set for a method with a body that works on the table of `cls` through inherited methods. */
  | { kind: 'mapper' | 'repository'; cls: ClassInfo; decl?: MethodInfo; op?: 'read' | 'write' }
  /** A request to another service, or a message. `to` is the source of the address or the name of the queue. */
  | { kind: 'external'; api: string; way: Way; to?: string; http?: string; /** The routing key, when it is known apart from the exchange. */ key?: string }
  /** A method of an interface that Spring implements with such requests. */
  | { kind: 'client'; cls: ClassInfo; decl: MethodInfo }
  /** A method that a service or an entity of the project inherits from MyBatis-Plus. */
  | { kind: 'plus'; cls: ClassInfo; entity: RType | null; op: 'read' | 'write' }

export type Doubt = 'multipleImpl' | 'overload' | 'ambiguousClass'

/** What a call site leads to: project methods and/or a data access endpoint. */
export interface ResolvedCall {
  name: string
  line: number
  targets: MethodInfo[]
  terminal?: Terminal
  /** Set when the target is a guess among several. */
  doubt?: Doubt
  /** The object comes out of a collection, so every implementation can be meant: which one is decided while the program runs. */
  any?: true
  /** With several implementations, and Spring puts one of them into a field: whoever knows which one knows it for every call on such a field. */
  choice?: { key: string; methods: Map<ClassInfo, MethodInfo[]> }
  /** The class of the object that a target runs on, where it can be only one. */
  selves?: Map<MethodInfo, ClassInfo>
  /** Only the declaration in this interface or class was found, no implementation. */
  noImpl?: ClassInfo
  /** The receiver's type could not be inferred, so the call leads nowhere on the map. */
  unknownReceiver?: boolean
  /** With an unknown receiver: a library made it without being given anything of the project, so its class is one of the library's. */
  fromLibrary?: boolean
  /** An event is published, and the targets are its listeners. */
  event?: {
    /** Listeners that hear only some of the events this may be. */
    possible: Set<MethodInfo>
    /** Every listener of the project, when the type of the event could not be inferred. */
    unknown?: MethodInfo[]
  }
  candidates?: ClassInfo[]
  ret: RType | null
}

interface Match {
  method: MethodInfo
  bindings?: Map<string, RType>
}

/** Infers receiver types and resolves call sites. Every call site is resolved once and remembered. */
export class Resolver {
  private readonly resolved = new Map<MethodInfo, (ResolvedCall | undefined)[]>()
  private readonly localTypes = new Map<MethodInfo, (RType | null | undefined)[]>()

  readonly queries: Queries
  private listeners?: Listeners
  /** Interfaces that are asked for by a parameter to which a call passes a lambda. */
  private readonly passed = new Set<ClassInfo>()

  constructor(private readonly program: Program) {
    this.queries = new Queries(program, this)
  }

  calls(m: MethodInfo): ResolvedCall[] {
    return m.calls.map((_, i) => this.call(m, i))
  }

  private call(m: MethodInfo, i: number): ResolvedCall {
    let memo = this.resolved.get(m)
    if (!memo) this.resolved.set(m, (memo = []))
    const hit = memo[i]
    if (hit) return hit
    const data = m.calls[i]
    if (!data) return { name: '', line: m.line, targets: [], ret: null }
    // A placeholder stops cycles such as a lambda parameter that depends on its own call.
    memo[i] = { name: data.name, line: data.line, targets: [], ret: null }
    const result = this.resolve(data, m)
    memo[i] = result
    return result
  }

  /** Whether an anonymous class or a lambda implements an interface. Complete once every call is resolved. */
  isInPlace(cls: ClassInfo): boolean {
    return this.passed.has(cls) || this.program.isInPlace(cls)
  }

  // --- expression types ----------------------------------------------------------------------------

  /** Type of an expression, as far as it can be told without a full type checker. */
  typeOf(e: Expr | undefined, m: MethodInfo): RType | null {
    if (!e) return null
    switch (e.k) {
      case 'this':
        return selfType(m.self ?? m.owner)
      case 'outer': {
        let c: ClassInfo | undefined = m.owner
        while (c && c.name !== e.name) c = this.program.outerOf(c)
        return c ? selfType(c) : null
      }
      case 'super': {
        const t = this.superType(m.owner, e.of)
        return (t?.cls && m.self && this.within(m.self, t.cls)) || t
      }
      case 'local':
        return this.localType(m, e.i)
      case 'name': {
        const field = this.program.fieldType(m.owner, e.name, this.ownerOf(m))
        if (field) return field
        const mapper = e.name === 'baseMapper' && this.mapperOf(selfType(m.self ?? m.owner))
        if (mapper) return mapper
        const r = this.program.resolveName(e.name, m.owner)
        if (r.cls || r.fqn) return { ...libraryType(e.name), ...r }
        const path = this.queries.imported(e.name, m.owner.unit)
        if (path) return path
        if (e.name === 'log' && this.program.hasGeneratedLogger(m.owner)) return libraryType('Logger')
        return /^[A-Z]/.test(e.name) ? libraryType(e.name) : null
      }
      case 'field': {
        const dotted = dottedName(e)
        const owner = this.typeOf(e.obj, m)
        if (owner?.cls) {
          const t = this.program.fieldType(owner.cls, e.name)
          if (t) return t
        }
        const path = this.queries.field(owner, e)
        if (path) return path
        const mapper = owner && e.name === 'baseMapper' && this.mapperOf(owner)
        if (mapper) return mapper
        if (!dotted) return null
        const r = this.program.resolveName(dotted, m.owner)
        if (r.cls) return { ...libraryType(e.name), ...r }
        if (!/^[A-Z]/.test(e.name)) return null
        // The name is only good for telling that it belongs to a library.
        const t = { ...libraryType(e.name), ...r }
        return this.program.isMissing(t) ? libraryType(e.name) : t
      }
      case 'call':
        return this.call(m, e.i).ret
      case 'type':
        return this.typeIn(e.type, m)
      case 'elem':
        return elementOf(this.typeOf(e.of, m))
      case 'either': {
        const [a, b] = e.of.map((x) => this.typeOf(x, m))
        // An empty list says less than one with elements.
        return a && (a.cls || a.args.length || !b?.args.length) ? a : (b ?? null)
      }
      default:
        return null
    }
  }

  /** One of the types that a class extends, with the type arguments that it gives. */
  private within(self: ClassInfo, cls: ClassInfo): RType | undefined {
    return this.program.lineage(selfType(self)).find((t) => t.cls === cls)
  }

  /** The class a method is in, as the class it runs on extends it. */
  private ownerOf(m: MethodInfo): RType | undefined {
    return m.self && this.within(m.self, m.owner)
  }

  /** A type that is written in a method. */
  private typeIn(type: string, m: MethodInfo): RType {
    const owner = this.ownerOf(m)
    const bindings = owner && bindingsOf(owner)
    for (const p of m.typeParams) bindings?.delete(p)
    return this.program.resolveType(type, m.owner, m, bindings)
  }

  private superType(cls: ClassInfo, of?: string): RType | null {
    if (of) return this.program.resolveType(of, cls)
    return cls.superclass ? this.program.resolveType(cls.superclass, cls) : null
  }

  private localType(m: MethodInfo, i: number): RType | null {
    let memo = this.localTypes.get(m)
    if (!memo) this.localTypes.set(m, (memo = []))
    const hit = memo[i]
    if (hit !== undefined) return hit
    memo[i] = null
    const local = m.locals[i]
    let t: RType | null = null
    if (local?.type) t = this.typeIn(local.type, m)
    else if (local?.init) t = this.typeOf(local.init, m)
    else if (local?.each) t = elementOf(this.typeOf(local.each, m))
    else if (local?.lambda) {
      const receiver = this.elementsFor(local.lambda.call, m)
      if (receiver && !receiver.cls && !receiver.dims) {
        if (CONTAINERS.has(receiver.base)) t = orNull(receiver.args[0])
        else if (MAPS.has(receiver.base)) t = orNull(receiver.args[local.lambda.pos])
      }
      t ??= this.queryIn(local.lambda, m)
    }
    memo[i] = t
    return t
  }

  /** page(pageable, query -> query.selectFrom(order)): what the method declares that the lambda is called with. */
  private queryIn({ call: at, pos, arg = 0 }: { call: number; pos: number; arg?: number }, m: MethodInfo): RType | null {
    const call = m.calls[at]
    if (!call || call.argc < 0) return null
    // The call itself is being resolved, so this only asks for what is declared under the name.
    const on = !call.obj || call.obj.k === 'this' ? selfType(m.self ?? m.owner) : this.typeOf(call.obj, m)
    for (const { method, bindings } of on?.cls ? this.program.methodsIn(on, call.name) : []) {
      const param = accepts(method, call.argc) ? method.params[arg] : undefined
      const type = param && this.queries.parameter(this.program.resolveType(param.type, method.owner, method, bindings), pos)
      if (type) return type
    }
    return null
  }

  /** What the elements come from that a lambda is called with: list in list.forEach(x -> ...) and list.sort(Comparator.comparing(x -> ...)). */
  private elementsFor(call: number, m: MethodInfo): RType | null {
    let on = this.typeOf(m.calls[call]?.obj, m)
    for (let i = call, depth = 0; on && !on.cls && WITHIN_CALL.has(on.base) && depth < 5; depth++) {
      const around = m.calls.findIndex((c) => c.args.some((a) => a.k === 'call' && a.i === i) || (c.obj?.k === 'call' && c.obj.i === i))
      if (around < 0) return null
      i = around
      on = this.typeOf(m.calls[i]?.obj, m)
    }
    return on
  }

  /** What a lambda or a method reference makes of an element. */
  private resultOf(fn: Expr | undefined, element: RType | null, m: MethodInfo): RType | null {
    if (fn?.k === 'lambda') return this.typeOf(fn.body, m)
    if (fn?.k === 'call') return m.calls[fn.i]?.name === 'identity' ? element : null
    const ref = fn?.k === 'ref' ? m.calls[fn.i] : undefined
    if (!ref || fn?.k !== 'ref') return null
    // Future::join does not say what the future holds, but its element does.
    const on = this.typeOf(ref.obj, m)
    if (element && !element.cls && on && !on.cls && on.base === element.base) return this.libraryResult(element, { ...ref, argc: 0 }, m)
    return this.call(m, fn.i).ret
  }

  /** stream.collect(...): a map keeps its elements, whatever else is not known about it. */
  private collected(collector: CallData | undefined, element: RType | null, m: MethodInfo): RType | null {
    const { name = '', args = [] } = collector ?? {}
    if (/^to(?:Unmodifiable)?(?:List|Set)$|^toCollection$/.test(name)) return element && libraryType('List', [element])
    if (/^to\w*Map$/.test(name)) return libraryType('Map', [this.resultOf(args[0], element, m) ?? UNKNOWN, this.resultOf(args[1], element, m) ?? UNKNOWN])
    if (!/^(?:groupingBy|partitioningBy)/.test(name)) return null
    const last = args.at(-1)
    const below = args.length > 1 && last?.k === 'call' ? this.collected(m.calls[last.i], element, m) : null
    return libraryType('Map', [this.resultOf(args[0], element, m) ?? UNKNOWN, args.length > 1 ? (below ?? UNKNOWN) : element ? libraryType('List', [element]) : UNKNOWN])
  }

  /** Result type of the library methods that pass element types along. */
  private libraryResult(on: RType, call: CallData, m: MethodInfo): RType | null {
    const { name } = call
    const [element] = on.args
    if (on.dims) return null
    if (TEXT_BUILDERS.has(on.base)) return name === 'toString' || name === 'substring' ? libraryType('String') : /^(?:append|insert|reverse|replace|delete)/.test(name) ? on : null
    if (DATES.has(on.base)) return /^(?:now|of|parse|from|plus|minus|with|truncatedTo)/.test(name) ? on : null
    if (HELPERS.has(on.base) && TO_ARGUMENT.test(name)) return this.typeOf(call.args[0], m)
    const asked = this.byClass(call, m)
    if (asked) return asked
    if (on.base === 'Class') return name === 'cast' ? (element ?? null) : null
    if (FUNCTIONS.has(on.base)) return name === 'apply' ? (on.args.at(-1) ?? null) : null
    if (RUNS.has(name)) {
      const result = this.resultOf(call.args[0], null, m)
      return result && libraryType(on.base, [result])
    }
    if (name === 'collect' && call.args[0]?.k === 'call') return this.collected(m.calls[call.args[0].i], element ?? null, m)
    if (on.base === 'Map' && !on.args.length && name === 'of') {
      const types = call.args.map((a) => this.typeOf(a, m) ?? UNKNOWN)
      return libraryType('Map', types.length ? [0, 1].map((at) => types.filter((_, i) => i % 2 === at).reduce((a, b) => (typeKey(a) === typeKey(b) ? a : UNKNOWN))) : [])
    }
    if (on.base === BUILDER) return name === 'build' ? (element ?? null) : on
    if (MAPS.has(on.base)) {
      const [key, value] = on.args
      if (['get', 'getOrDefault', 'remove', 'computeIfAbsent'].includes(name)) return value ?? null
      if (on.args.some((a) => a.base === '?' && !a.cls) && ['values', 'keySet', 'entrySet'].includes(name)) return null
      if (name === 'values' && value) return libraryType('Collection', [value])
      if (name === 'keySet' && key) return libraryType('Set', [key])
      if (name === 'entrySet') return libraryType('Set', [libraryType('Entry', on.args)])
      return null
    }
    if (on.base === 'Entry') return name === 'getKey' ? (on.args[0] ?? null) : name === 'getValue' ? (on.args[1] ?? null) : null
    if (!on.args.length && FACTORIES.has(name)) {
      const arg = this.typeOf(call.args[0], m)
      if (!arg) return null
      if (['Optional', 'List', 'Set', 'Stream', 'Mono', 'Flux', 'ResponseEntity', 'CompletableFuture'].includes(on.base)) return libraryType(on.base, [arg])
      if (on.base === 'Arrays' || on.base === 'Collections') return libraryType('List', [arg.dims ? { ...arg, dims: arg.dims - 1 } : arg])
      return null
    }
    if (on.base === 'Arrays' && name === 'stream') {
      const arg = elementOf(this.typeOf(call.args[0], m))
      return arg && libraryType('Stream', [arg])
    }
    if (on.base === 'String') return name === 'length' || name === 'indexOf' ? libraryType('int') : /^(trim|substring|replace|toLowerCase|toUpperCase|concat|strip)/.test(name) ? on : null
    if (!element) return null
    // Retrofit: orders.find(id).execute().body()
    if (on.base === 'Call') return name === 'execute' ? libraryType('Response', [element]) : null
    if (on.base === 'Response') return name === 'body' ? element : null
    if (!CONTAINERS.has(on.base)) return null
    if (TO_ELEMENT.has(name)) return element
    if (TO_SAME.has(name)) return on
    if (TO_OPTIONAL.has(name)) return libraryType('Optional', [element])
    if (TO_LIST.has(name)) return libraryType('List', [element])
    if (name === 'stream' || name === 'parallelStream') return libraryType('Stream', [element])
    if (name === 'iterator') return libraryType('Iterator', [element])
    if (name === 'map' || name === 'flatMap' || name === 'mapToObj' || name === 'thenApply') {
      const out = this.resultOf(call.args[0], element, m)
      if (!out) return null
      return name === 'flatMap' ? libraryType(on.base, out.args) : libraryType(on.base, [out])
    }
    return null
  }

  /** The type a library method returns because an argument names it. */
  private byClass(call: CallData, m: MethodInfo): RType | null {
    const wrapper = BY_CLASS[call.name]
    if (wrapper === undefined) return null
    const token = call.args.map((a) => this.typeOf(a, m)).findLast((t) => t && !t.cls && TYPE_TOKENS.has(t.base))
    const [type] = token?.args ?? []
    if (!type || type.base === '?') return null
    if (!wrapper) return type
    return libraryType(wrapper, wrapper === 'Map' ? [libraryType('String'), type] : [type])
  }

  // --- methods ---------------------------------------------------------------------------------------

  /** Methods a call by this name can mean, overridden declarations removed, narrowed by argument types. */
  private matches(on: RType, call: CallData, m: MethodInfo, bodyOnly = false): Match[] {
    const found: Match[] = []
    const signatures = new Set<string>()
    const all = this.program.methodsIn(on, call.name)
    for (const { method, bindings } of all) {
      if (bodyOnly && !method.hasBody) continue
      if (all.length > 1) {
        const signature = signatureOf(method, bindings)
        if (signatures.has(signature)) continue
        signatures.add(signature)
      }
      if (accepts(method, call.argc)) found.push(bindings ? { method, bindings } : { method })
    }
    const left = this.narrow(found, call, m)
    // selectList(wrapper) in the project's own selectList(filter) is the one that MyBatis-Plus adds.
    const [only] = left
    return only && left.length === 1 && this.program.plus(on) && call.args.some((a, i) => this.misfit(a, this.paramOf(only, i), m)) ? [] : left
  }

  private paramOf(x: Match, i: number): RType | null {
    const p = x.method.params[i]
    return p ? this.program.resolveType(p.type, x.method.owner, x.method, x.bindings) : null
  }

  private misfit(arg: Expr, param: RType | null, m: MethodInfo): boolean {
    return (isFunction(arg) && !takesFunction(param)) || this.fit(this.typeOf(arg, m), param) === NO
  }

  private narrow(found: Match[], call: CallData, m: MethodInfo): Match[] {
    if (found.length < 2) return found
    if (call.argc < 0) return this.narrowReference(found, call, m)
    const exact = found.filter((x) => x.method.params.length === call.argc)
    let pool = exact.length ? exact : found
    if (pool.length < 2) return pool
    const args = call.args.map((a) => this.typeOf(a, m))
    const fit = (x: Match): number[] => args.map((a, i) => (isFunction(call.args[i]) && !takesFunction(this.paramOf(x, i)) ? NO : this.fit(a, this.paramOf(x, i))))
    pool = pool.filter((x) => !fit(x).includes(NO))
    if (pool.length < 2) return pool.length ? pool : found
    // Only a full set of known argument types can single out one overload.
    const scored = pool.map((x) => ({ x, fits: fit(x) }))
    const differs = (i: number): boolean => new Set(pool.map((x) => typeKey(this.paramOf(x, i)))).size > 1
    if (args.some((_, i) => differs(i) && scored.every((s) => s.fits[i] === UNSURE))) return pool
    const total = (s: { fits: number[] }): number => s.fits.reduce((a, b) => a + b, 0)
    const best = Math.max(...scored.map(total))
    return scored.filter((s) => total(s) === best).map((s) => s.x)
  }

  /** list.stream().map(Orders::toView): the elements of the list tell which toView is meant. */
  private narrowReference(found: Match[], call: CallData, m: MethodInfo): Match[] {
    const on = this.givenTo(call, m)
    const element = on && !on.cls && !MAPS.has(on.base) ? elementOf(on) : null
    if (!element) return found
    const scored = found.map((x) => {
      const [p] = x.method.params
      // Without a parameter it is called on the element itself.
      const param = p ? this.program.resolveType(p.type, x.method.owner, x.method, x.bindings) : selfType(x.method.owner)
      return { x, fit: x.method.params.length > 1 ? NO : this.fit(element, param) }
    })
    const best = Math.max(...scored.map((s) => s.fit))
    return best > UNSURE ? scored.filter((s) => s.fit === best).map((s) => s.x) : found
  }

  /** What the method that is given a method reference is called on. */
  private givenTo(ref: CallData, m: MethodInfo): RType | null {
    const at = m.calls.indexOf(ref)
    const around = m.calls.findIndex((c) => c.args.some((a) => a.k === 'ref' && a.i === at))
    return around < 0 ? null : this.elementsFor(around, m)
  }

  /** How well an argument fits a parameter; NO only when it certainly does not. */
  private fit(arg: RType | null, param: RType | null): number {
    if (!arg || !param || arg.typeVar || param.typeVar) return UNSURE
    if (arg.dims !== param.dims) return SUPERTYPES_OF_ANYTHING.has(param.base) ? LOOSE : NO
    if (arg.cls && param.cls) return arg.cls === param.cls ? EXACT : this.program.isSubclass(arg.cls, param.cls) ? LOOSE : NO
    const a = BOXED[arg.base] ?? arg.base
    const p = BOXED[param.base] ?? param.base
    if (a === p && !arg.cls && !param.cls) return EXACT
    if (SUPERTYPES_OF_ANYTHING.has(p)) return LOOSE
    if (SCALARS.has(a) && SCALARS.has(p)) return NUMERIC.includes(a) && NUMERIC.includes(p) && NUMERIC.indexOf(a) < NUMERIC.indexOf(p) ? LOOSE : NO
    if ((SCALARS.has(a) && param.cls) || (arg.cls && SCALARS.has(p))) return NO
    if (param.cls && !arg.cls && ((arg.fqn && !this.program.isMissing(arg)) || isWrapper([arg]))) return NO
    // Neither a list nor a date is ever a class of the project, or one of the other.
    const kinds = [kindOf(a), kindOf(p)]
    if (kinds[0] && (param.cls || (kinds[1] && kinds[0] !== kinds[1]))) return NO
    if (kinds[1] && arg.cls && !this.program.libraryTypes(arg).some((t) => !SUPERTYPES_OF_ANYTHING.has(t.base))) return NO
    return UNSURE
  }

  private returnType(x: Match, call: CallData, m: MethodInfo): RType | null {
    const { method } = x
    if (method.name === '<init>' || !method.ret || method.ret === 'void') return null
    const bindings = method.typeParams.length ? this.inferred(x, call, m) : x.bindings
    return this.program.resolveType(method.ret, method.owner, method, bindings)
  }

  /** Adds the type parameters of a generic method, as the arguments give them: T of `<T> T proxyOf(T target)`. */
  private inferred({ method, bindings }: Match, call: CallData, m: MethodInfo): Map<string, RType> {
    const out = new Map(bindings)
    for (const p of method.typeParams) out.delete(p)
    const known = new Map(out)
    const bind = (param: RType, arg: RType): void => {
      if (param.typeVar && method.typeParams.includes(param.base)) {
        if (!out.has(param.base) && arg.dims >= param.dims) out.set(param.base, { ...arg, dims: arg.dims - param.dims })
      } else if (param.base === arg.base && param.args.length === arg.args.length) param.args.forEach((p, i) => bind(p, arg.args[i] as RType))
      else {
        const [p, a] = [this.queries.inner(param), this.queries.inner(arg)]
        if (p?.typeVar && a) bind(p, a)
      }
    }
    method.params.forEach((p, i) => {
      const given = call.args[i]
      if (given?.k === 'lambda' || given?.k === 'ref') {
        // <T> T read(Supplier<T> from): what the lambda returns.
        const param = this.program.resolveType(p.type, method.owner, method, known)
        const result = this.returnedBy(param)
        const made = result?.typeVar && this.resultOf(given, null, m)
        if (result && made) bind(result, made)
        return
      }
      const arg = p.varargs ? null : this.typeOf(call.args[i], m)
      if (arg) bind(this.program.resolveType(p.type, method.owner, method, known), arg)
    })
    return out
  }

  /** The type argument of a functional interface that says what it returns. */
  private returnedBy(t: RType): RType | null {
    if (!t.cls) return RETURNING.has(t.base) ? orNull(t.args.at(-1)) : null
    const [only, more] = t.cls.kind === 'interface' ? t.cls.methods.filter((x) => !x.hasBody) : []
    return only && !more && only.ret !== 'void' ? this.program.resolveType(only.ret, t.cls, only, bindingsOf(t)) : null
  }

  // --- calls -------------------------------------------------------------------------------------------

  private resolve(call: CallData, m: MethodInfo): ResolvedCall {
    const res: ResolvedCall = { name: call.name, line: call.line, targets: [], ret: null }
    if (!call.obj) return this.resolveUnqualified(call, m, res)
    const on = this.typeOf(call.obj, m)
    if (!on && call.name === '<init>') return res
    if (!on) return { ...res, ret: this.byClass(call, m), unknownReceiver: true, ...(this.isFromLibrary(call.obj, m) || (call.name === 'build' && this.startsInLibrary(call.obj, m)) ? { fromLibrary: true } : {}) }
    if (call.name === '<init>') return this.construct(on, call, m, res)
    const bound = on.typeVar && !on.dims ? this.program.boundOf(on.base, m) : null
    if (bound) return this.resolveOn(bound, call, m, res)
    if (call.obj.k === 'super') {
      const found = this.matches(on, call, m, true)
      const plus = !found.length && this.program.plus(on)
      return plus ? this.inherited(plus, selfType(m.self ?? m.owner), call, res) : this.finish(res, found, call, m, m.self ?? m.owner)
    }
    return this.resolveOn(on, call, m, res)
  }

  /** Constructors are not inherited, and one that has no source does nothing that is worth a mark. */
  private construct({ cls }: RType, call: CallData, m: MethodInfo, res: ResolvedCall): ResolvedCall {
    const found = (cls?.methods ?? []).filter((x) => x.name === '<init>' && x.id !== m.id && accepts(x, call.argc)).map((method) => ({ method }))
    return found.length ? this.finish(res, this.narrow(found, call, m), call, m) : res
  }

  /** The result of a library call that no argument or type argument ties to the project. */
  private isFromLibrary(e: Expr | undefined, m: MethodInfo): boolean {
    if (e?.k === 'local') {
      const local = m.locals[e.i]
      if (!local || local.type) return false
      return this.isFromLibrary(local.init ?? local.each ?? (local.lambda && m.calls[local.lambda.call]?.obj), m)
    }
    if (e?.k === 'elem') return this.isFromLibrary(e.of, m)
    if (e?.k === 'either') return e.of.every((x) => this.isFromLibrary(x, m))
    const call = e?.k === 'call' ? m.calls[e.i] : undefined
    if (!call?.obj) return false
    const on = this.typeOf(call.obj, m)
    // Without its full name, a class may just as well be one of the project that was not found.
    if (on ? !(on.fqn || KNOWN.has(on.base)) || this.isOfProject(on) : !this.isFromLibrary(call.obj, m)) return false
    return call.args.every((a) => {
      const t = this.typeOf(a, m)
      return t ? !this.isOfProject(t) : this.isFromLibrary(a, m)
    })
  }

  /** ReadRequest.newBuilder().setGroup(group): whatever a builder of a library is given, it does not become one of the project. */
  private startsInLibrary(e: Expr | undefined, m: MethodInfo): boolean {
    let at = e
    for (let steps = 0; at && steps < 200; steps++) {
      if (at.k === 'local') at = m.locals[at.i]?.type ? undefined : m.locals[at.i]?.init
      else if (at.k === 'call') {
        const obj: Expr | undefined = m.calls[at.i]?.obj
        const on = this.typeOf(obj, m)
        if (on) return !on.cls && !on.typeVar
        at = obj
      } else return false
    }
    return false
  }

  private isOfProject(t: RType): boolean {
    return !!t.cls || !!t.typeVar || t === UNKNOWN || this.program.isMissing(t) || t.args.some((a) => this.isOfProject(a))
  }

  /** foo(): a method of this class, of an enclosing class, or a static import. */
  private resolveUnqualified(call: CallData, m: MethodInfo, res: ResolvedCall): ResolvedCall {
    for (let c: ClassInfo | undefined = m.owner; c; c = this.program.outerOf(c)) {
      const self = selfType(c)
      const own = this.matches(self, call, m)
      if (!own.length) continue
      if (own.some((x) => x.method.fixed)) return this.finish(res, own, call, m, m.self ?? c)
      return this.resolveOn(c === m.owner && m.self ? selfType(m.self) : self, call, m, res)
    }
    for (let c: ClassInfo | undefined = m.owner; c; c = this.program.outerOf(c)) {
      const self = selfType(c === m.owner && m.self ? m.self : c)
      const plus = this.program.plus(self)
      if (plus && (plusOperation(plus.kind, call.name) || call.name === 'getBaseMapper' || startsChain(call.name, call.argc))) return this.resolveOn(self, call, m, res)
      if (REPOSITORY_METHOD.test(call.name) && this.program.role(c) === 'repository') return this.resolveOn(self, call, m, res)
    }
    const query = this.queries.implied(call, m)
    if (query) return this.resolveOn(query, call, m, res)
    const { statics, staticStars } = m.owner.unit
    const named = statics.get(call.name)
    for (const owner of named ? [named] : staticStars) {
      const [cls] = this.program.classesNamed(owner)
      if (cls && this.matches(selfType(cls), call, m).length) return this.resolveOn(selfType(cls), call, m, res)
    }
    if (named && !this.program.classesNamed(named).length) return { ...res, ret: this.libraryResult({ ...libraryType(named.slice(named.lastIndexOf('.') + 1)), fqn: named }, call, m) }
    return res
  }

  private resolveOn(on: RType, call: CallData, m: MethodInfo, res: ResolvedCall): ResolvedCall {
    const { program } = this
    const { cls } = on
    if (on.dims) return res
    if (!cls) {
      const query = this.queries.result(on, call, m)
      if (query) return { ...res, ...query }
      if (JDBC_TYPES.has(on.base)) {
        const op = JDBC_READ.test(call.name) ? 'read' : WRITE_NAME.test(call.name) ? 'write' : 'unknown'
        const { sql } = call
        const entity = on.base === 'EntityManager' && ENTITY_CALLS.has(call.name) ? this.entityOf(this.typeOf(call.args[0], m)) : undefined
        return { ...res, ret: this.byClass(call, m), terminal: { kind: 'jdbc', api: on.base, op, ...(sql && !on.base.startsWith('SqlSession') ? { sql } : {}), ...(entity ? { entity } : {}) } }
      }
      if (STORES.test(on.base)) {
        const op = STORE_WRITE.test(call.name) ? 'write' : STORE_READ.test(call.name) ? 'read' : undefined
        const entity = op && call.args.map((a) => this.entityOf(this.typeOf(a, m))).find((e) => e)
        if (op) return { ...res, ret: this.byClass(call, m), terminal: { kind: 'jdbc', api: on.base, op, ...(entity ? { entity } : {}) } }
      }
      // A base class for the DAOs of all entities works on the repository that its subclasses hand it.
      if (REPOSITORY_BASES.has(on.base) && REPOSITORY_METHOD.test(call.name)) {
        const [entity] = on.args
        const op = WRITE_NAME.test(call.name) ? 'write' : 'read'
        return { ...res, terminal: { kind: 'jdbc', api: on.base, op, builtIn: true, ...(entity?.cls ? { entity: entity.cls } : {}) }, ret: repositoryResult(call.name, orNull(entity)) }
      }
      const sends = this.sends(on, call, m)
      if (sends) return { ...res, ...sends }
      if (isPublishing(on.base, call.name)) return { ...res, ...this.publish(call, m) }
      if (isChain(on)) return this.onChain(on, call, res)
      if (isPlusClass(on, 'Db')) return this.onDb(call, m, res)
      if (isPlusClass(on, 'ChainWrappers')) return { ...res, ret: libraryType(chainType(call.name), this.entityArgs(call, m)) }
      const plus = program.plus(on)
      if (plus) return this.inherited(plus, on, call, res)
      if (isPlusClass(on, 'Wrappers')) return { ...res, ret: { ...on, base: 'Wrapper', args: this.entityArgs(call, m) } }
      if (isWrapper([on])) return { ...res, ret: on }
      if (!isPlusType(on) && program.isMissing(on)) return { ...res, terminal: { kind: 'missing', type: on.base, fqn: on.fqn ?? on.base } }
      if (on.typeVar) return { ...res, unknownReceiver: true }
      return { ...res, ret: orNull(this.libraryResult(on, call, m)) }
    }
    if (on.candidates) res = { ...res, doubt: 'ambiguousClass', candidates: on.candidates }
    const role = program.role(cls)
    const declared = this.matches(on, call, m)
    if (role === 'mapper' || role === 'repository') {
      const [first] = declared
      if (!first && (OBJECT_METHODS.has(call.name) || (role === 'mapper' && startsChain(call.name, call.argc)))) return res
      // Spring Data puts a class of the project behind the methods of an interface that is not a repository itself.
      const part = role === 'repository' && first && !first.method.hasBody && first.method.owner !== cls ? first.method.owner : undefined
      if (part && program.role(part) !== 'repository' && program.implementersOf(part).some((c) => !c.abstract)) {
        const as = program.lineage(on).find((t) => t.cls === part) ?? selfType(part)
        return this.dispatch(as, part, declared.filter((x) => x.method.owner === part), call, m, res)
      }
      const ret = first ? this.returnType(first, call, m) : role === 'repository' ? repositoryResult(call.name, program.repositoryEntity(cls)) : libraryResultOf(call.name, program.plus(on)?.entity)
      let op: 'read' | 'write' | undefined
      if (first?.method.hasBody) {
        // A default method. One of a generic base works on whatever table the interface that is called has.
        if (first.method.owner.typeParams.length) op = this.throughSelf(on, first.method)
        if (!op) return this.finish(res, declared.filter((x) => x.method.hasBody), call, m, cls)
      }
      return { ...res, terminal: { kind: role, cls, ...(first ? { decl: first.method } : {}), ...(op ? { op } : {}) }, ret }
    }
    if (role === 'external') {
      const [first] = declared
      if (first && !first.method.hasBody) return { ...res, terminal: { kind: 'client', cls, decl: first.method }, ret: this.returnType(first, call, m) }
    }
    if (!declared.length) {
      const query = this.queries.isSupported(cls) ? this.queries.implied(call, m) : null
      if (query) return this.resolveOn(query, call, m, res)
      if ((call.name === 'builder' || call.name === 'toBuilder') && !call.argc && program.hasAnnotation(cls, 'Builder', 'SuperBuilder')) return { ...res, ret: libraryType(BUILDER, [on]) }
      const plus = program.plus(on)
      if (plus && (plusOperation(plus.kind, call.name) || call.name === 'getBaseMapper' || startsChain(call.name, call.argc))) {
        // The project may have its own version of the method in the class behind an interface.
        const own = cls.kind === 'interface' && program.implementersOf(cls).some((c) => !c.abstract && this.matches(selfType(c), call, m, true).length)
        return own ? this.dispatch(on, cls, [], call, m, res) : this.inherited(plus, on, call, res)
      }
      if (!/^(get|is)[A-Z]/.test(call.name) && isWrapper(program.libraryTypes(on))) return { ...res, ret: on }
      // A setter that something is called on, or that is handed on, returns its object.
      if (call.argc === 1 && (/^set[A-Z]/.test(call.name) || program.fieldType(cls, call.name))) return { ...res, ret: on }
      // Accessors generated by Lombok or a record have no source; the field gives their type.
      const field = accessorField(call.name, call.argc)
      return { ...res, ret: (field ? (program.fieldType(cls, field) ?? program.fieldType(cls, call.name)) : null) ?? this.byClass(call, m) }
    }
    // A chain of the project's own, built on the wrappers of MyBatis-Plus: its table is in its type.
    const entity = on.args.find((a) => a.cls && program.role(a.cls) === 'entity')?.cls
    const op = entity && declared[0]?.method.hasBody && isWrapper(program.libraryTypes(on)) && this.throughSelf(on, declared[0].method)
    if (op) return { ...res, terminal: { kind: 'jdbc', api: cls.name, op, entity }, ret: this.returnType(declared[0] as Match, call, m) }
    if (cls.kind !== 'interface') {
      const concrete = declared.filter((x) => x.method.hasBody)
      if (concrete.length) return this.finish(res, concrete, call, m, cls)
    }
    return this.dispatch(on, cls, declared, call, m, res)
  }

  /** Calls of HTTP clients and messaging templates. */
  private sends(on: RType, call: CallData, m: MethodInfo): Pick<ResolvedCall, 'terminal' | 'ret'> | null {
    const { name, to } = call
    if (FLUENT_CLIENTS.has(on.base)) {
      if (name === 'create' || name === 'build') return { ret: on }
      return FLUENT_METHOD.test(name) ? { ret: { ...on, base: REQUEST, args: [libraryType(on.base), libraryType(name === 'method' ? (httpMethodIn(call) ?? '') : name.toUpperCase())] } } : null
    }
    if (on.base === REQUEST) {
      const [client, http] = on.args
      if (name === 'uri') return { ret: on, terminal: { kind: 'external', api: client?.base ?? '', way: 'httpCall', ...(http?.base ? { http: http.base } : {}), ...(to?.text ? { to: to.text } : {}) } }
      return { ret: /^(?:body\w+|toEntity\w*|exchange\w*)$/.test(name) || (name === 'body' && this.byClass(call, m)) ? this.byClass(call, m) : on }
    }
    const sends = sender(on.base, name)
    if (!sends) return null
    const http = sends.way === 'httpCall' ? (sends.http ?? httpMethodIn(call) ?? to?.http) : undefined
    return { ret: orNull(this.libraryResult(on, call, m)), terminal: { kind: 'external', api: on.base, way: sends.way, ...(http ? { http } : {}), ...(to?.text ? { to: to.text } : {}), ...(to?.key ? { key: to.key } : {}) } }
  }

  private publish(call: CallData, m: MethodInfo): Pick<ResolvedCall, 'targets' | 'event'> {
    const listeners = (this.listeners ??= new Listeners(this.program))
    const [arg] = call.args
    const type = this.typeOf(arg, m)
    // Object, ApplicationEvent and type variables only say that it is some event.
    if (!type || type.typeVar || type.candidates || (!type.cls && VAGUE_EVENTS.has(type.base))) return { targets: [], event: { possible: new Set(), unknown: listeners.methods } }
    const { certain, possible } = listeners.of(type, arg?.k === 'type')
    return { targets: [...certain, ...possible], event: { possible: new Set(possible) } }
  }

  // --- MyBatis-Plus ----------------------------------------------------------------------------------------

  /** The mapper behind a service: `baseMapper` and getBaseMapper(). */
  private mapperOf(service: RType): RType | null {
    const plus = this.program.plus(service)
    if (plus?.kind !== 'service') return null
    return plus.mapper?.cls ? plus.mapper : libraryType('BaseMapper', plus.entity ? [plus.entity] : [])
  }

  private inherited(plus: Plus, on: RType, call: CallData, res: ResolvedCall): ResolvedCall {
    const { entity } = plus
    if (call.name === 'getBaseMapper') return { ...res, ret: this.mapperOf(on) }
    if (plus.kind === 'service' && startsChain(call.name, call.argc)) return { ...res, ret: libraryType(chainType(call.name), entity ? [entity] : []) }
    const op = plusOperation(plus.kind, call.name)
    if (!op) return res
    const terminal: Terminal = on.cls ? { kind: 'plus', cls: on.cls, entity, op } : { kind: 'jdbc', api: on.base, op, ...(entity?.cls ? { entity: entity.cls } : {}) }
    return { ...res, terminal, ret: libraryResultOf(call.name, entity) }
  }

  /** lambdaQuery().eq(...).list(): only the end of the chain runs a statement. */
  private onChain(on: RType, call: CallData, res: ResolvedCall): ResolvedCall {
    const op = chainOperation(call.name)
    if (!op) return { ...res, ret: on }
    const [entity] = on.args
    return { ...res, terminal: { kind: 'jdbc', api: on.base.replace('Wrapper', ''), op, ...(entity?.cls ? { entity: entity.cls } : {}) }, ret: libraryResultOf(call.name, entity) }
  }

  /** Db.save(user), Db.getById(id, User.class): the static methods take the entity from an argument. */
  private onDb(call: CallData, m: MethodInfo, res: ResolvedCall): ResolvedCall {
    const entities = this.entityArgs(call, m)
    if (startsChain(call.name, 0) && (call.name !== 'update' || (call.argc === 1 && this.typeOf(call.args[0], m)?.base === 'Class'))) return { ...res, ret: libraryType(chainType(call.name), entities) }
    const op = plusOperation('service', call.name)
    const entity = entities[0]
    return op ? { ...res, terminal: { kind: 'jdbc', api: 'Db', op, ...(entity?.cls ? { entity: entity.cls } : {}) }, ret: libraryResultOf(call.name, entity) } : res
  }

  /** The entity an argument is, holds or stands for: a user, a list of them, User.class, a wrapper or a mapper. */
  private entityArgs(call: CallData, m: MethodInfo): RType[] {
    for (const a of call.args) {
      const t = this.typeOf(a, m)
      if (!t) continue
      const found = t.cls && this.program.role(t.cls) === 'mapper' ? this.program.plus(t)?.entity : [t, ...t.args].find((x) => x.cls && this.program.role(x.cls) === 'entity')
      if (found) return [found]
    }
    return []
  }

  /** What a method of a generic type does to the table of its type argument: through its own methods or a mapper it holds. */
  private throughSelf(on: RType, start: MethodInfo): 'read' | 'write' | undefined {
    const seen = new Set([start])
    let op: 'read' | 'write' | undefined
    for (const m of seen) {
      for (const call of m.calls) {
        const db = call.obj?.k === 'name' && call.obj.name === 'Db'
        const mapper = !db && call.obj && call.obj.k !== 'this' ? this.typeOf(call.obj, m) : null
        if (mapper ? !(mapper.cls ? this.program.role(mapper.cls) === 'mapper' : this.program.plus(mapper)?.kind === 'mapper') : call.obj && call.obj.k !== 'this' && !db) continue
        const own = db ? [] : this.matches(mapper ?? on, call, m)
        const bodies = own.filter((x) => x.method.hasBody)
        for (const x of bodies) seen.add(x.method)
        if (bodies.length) continue
        const kind = db ? 'service' : this.program.plus(mapper ?? on)?.kind
        const does = own.length || !kind ? (REPOSITORY_METHOD.test(call.name) ? (WRITE_NAME.test(call.name) ? 'write' : 'read') : undefined) : plusOperation(kind, call.name)
        if (does && op !== 'write') op = does
      }
    }
    return op
  }

  /** The entity of an object, or of its class: find(Order.class, id). */
  private entityOf(t: RType | null): ClassInfo | undefined {
    const cls = t?.base === 'Class' && !t.cls ? t.args[0]?.cls : t?.cls
    return cls && this.program.role(cls) === 'entity' ? cls : undefined
  }

  /** An interface or abstract method: look for implementations. */
  private dispatch(on: RType, cls: ClassInfo, declared: Match[], call: CallData, m: MethodInfo, res: ResolvedCall): ResolvedCall {
    const ret = declared[0] ? this.returnType(declared[0], call, m) : null
    const all = this.program.implementersOf(cls)
    const concrete = all.filter((c) => !c.abstract)
    const { fitting, open } = this.fitting(concrete.length ? concrete : all, on)
    const field = fitting.length > 1 ? this.injectedField(call.obj, m) : null
    const chosen = field && this.program.chosenBean(fitting, field)
    const methods = new Map<ClassInfo, MethodInfo[]>()
    let overload = false
    for (const c of chosen ? [chosen] : fitting) {
      const found = this.matches(selfType(c), call, m, true)
      if (found.length > 1) overload = true
      if (found.length) methods.set(c, found.map((x) => x.method))
    }
    if (methods.size) {
      const targets = [...new Set([...methods.values()].flat())]
      for (const x of declared) this.notePassed(x.method, call)
      // Classes that share a method share what it does as well, unless it is known which of them is meant.
      const selves = new Map<MethodInfo, ClassInfo>()
      const shared = new Set<MethodInfo>()
      for (const [c, list] of methods) {
        for (const t of list) {
          if (selves.has(t)) shared.add(t)
          else selves.set(t, c)
        }
      }
      for (const t of shared) selves.delete(t)
      res = { ...res, selves }
      const several = open || new Set(targets.map((t) => t.owner)).size > 1
      if (several && !res.doubt && !overload && (call.argc < 0 ? this.isForElements(call, m) : this.isOneOfMany(call.obj, m))) return { ...res, targets, ret, any: true }
      const doubt = res.doubt ?? (several ? 'multipleImpl' : overload ? 'overload' : undefined)
      // The type arguments decide between the implementations of a generic interface, so there one answer is not enough.
      const choice = doubt === 'multipleImpl' && field?.name && !cls.typeParams.length ? { key: `${cls.id} ${field.name} ${sourceRoot(m.owner.unit)}`, methods } : undefined
      return { ...res, targets, ret, ...(doubt ? { doubt } : {}), ...(choice ? { choice } : {}) }
    }
    const done = this.finish(res, declared, call, m)
    if (declared.some((x) => x.method.hasBody) || [cls, ...concrete].some((c) => this.extendsLibrary(c))) return done
    const beans = this.program.beansInPlace(cls)
    if (beans.length) return { ...done, targets: beans, ...(beans.length > 1 ? { doubt: 'multipleImpl' } : {}) }
    // The constants of an enum have to implement its abstract methods. Accessors may be written by a record or by Lombok.
    const written = cls.kind === 'enum' || this.program.isGenerated(cls) || [cls, ...concrete].some((c) => this.hasAccessor(c, call))
    return written ? done : { ...done, noImpl: cls }
  }

  private hasAccessor(cls: ClassInfo, { name, argc }: CallData): boolean {
    const field = argc === 1 ? accessorField(name.replace(/^set/, 'get'), 0) : accessorField(name, argc < 0 ? 0 : argc)
    return !!field && !!(this.program.fieldType(cls, field) ?? this.program.fieldType(cls, name))
  }

  private notePassed(to: MethodInfo, call: CallData): void {
    call.args.forEach((a, i) => {
      const type = a.k === 'lambda' || a.k === 'ref' ? to.params[i]?.type : undefined
      const cls = type && this.program.resolveType(type, to.owner, to).cls
      if (cls) for (const t of this.program.lineage(selfType(cls))) if (t.cls) this.passed.add(t.cls)
    })
  }

  /**
   * Leaves out the implementations of other type arguments: Handler<Order> is not a Handler<Refund>. It stays
   * open whether a class for any argument, such as Logged<T>, is the one that is meant.
   */
  private fitting(classes: ClassInfo[], on: RType): { fitting: ClassInfo[]; open?: boolean } {
    if (!on.args.length || classes.length < 2) return { fitting: classes }
    const argsOf = (c: ClassInfo): RType[] => this.program.supertypes(c).find((s) => s.cls === on.cls)?.args ?? []
    const fitting = classes.filter((c) => {
      const args = argsOf(c)
      return args.length !== on.args.length || !args.some((a, i) => this.program.conflicts(a, on.args[i] as RType))
    })
    const [first] = fitting
    if (!first || fitting.length === classes.length) return { fitting: classes }
    const args = argsOf(first)
    return { fitting, open: fitting.length === 1 && (!args.length || args.some((a) => a.typeVar)) }
  }

  /** An element of a list, a map or an array: from a loop, a stream or a lookup, here or in the method that returns it. */
  private isOneOfMany(e: Expr | undefined, m: MethodInfo, seen = new Set<unknown>()): boolean {
    if (!e || seen.has(e) || seen.size > 50) return false
    seen.add(e)
    /** One of the elements of the first, or what the one element of an Optional is. */
    const from = (container: Expr | undefined): boolean => isMany(container ? this.typeOf(container, m) : null) || this.isOneOfMany(container, m, seen)
    if (e.k === 'elem') return from(e.of)
    if (e.k === 'either') return e.of.some((x) => this.isOneOfMany(x, m, seen))
    if (e.k === 'local') {
      const local = m.locals[e.i]
      if (local?.each) return from(local.each)
      if (local?.lambda) return isMany(this.elementsFor(local.lambda.call, m)) || this.isOneOfMany(m.calls[local.lambda.call]?.obj, m, seen)
      return this.isOneOfMany(local?.init, m, seen)
    }
    const call = e.k === 'call' ? m.calls[e.i] : undefined
    if (!call || e.k !== 'call') return false
    const { targets } = this.call(m, e.i)
    if (targets.length) return targets.some((t) => t.returns?.some((r) => this.isOneOfMany(r, t, seen)))
    if (HELPERS.has(this.typeOf(call.obj, m)?.base ?? '') && TO_ARGUMENT.test(call.name)) return this.isOneOfMany(call.args[0], m, seen)
    // Of a list of lists, the inner one is not what is looked for: its elements have another type.
    return from(call.obj)
  }

  /** Sender::send, given to a method that calls it for each element. */
  private isForElements(ref: CallData, m: MethodInfo): boolean {
    const at = m.calls.indexOf(ref)
    const around = m.calls.findIndex((c) => c.args.some((a) => a.k === 'ref' && a.i === at))
    return around >= 0 && (isMany(this.elementsFor(around, m)) || this.isOneOfMany(m.calls[around]?.obj, m))
  }

  /** The field a receiver is read from, directly or with a getter, when Spring fills it. */
  private injectedField(e: Expr | undefined, m: MethodInfo): Injection | null {
    let of: ClassInfo | null | undefined
    let name: string | null = null
    if (e?.k === 'name') [of, name] = [m.owner, e.name]
    else if (e?.k === 'field') [of, name] = [this.typeOf(e.obj, m)?.cls, e.name]
    else if (e?.k === 'call') {
      const get = m.calls[e.i]
      if (get) [of, name] = [get.obj ? this.typeOf(get.obj, m)?.cls : m.owner, accessorField(get.name, get.argc)]
    }
    const owner = of && name ? this.program.fieldOwner(of, name)?.cls : undefined
    return owner && name ? this.program.injection(owner, name) : null
  }

  /** The class may inherit an implementation from a library. What MyBatis-Plus adds is known, and works on data. */
  private extendsLibrary(cls: ClassInfo): boolean {
    const seen = new Set<ClassInfo>()
    for (let c: ClassInfo | undefined = cls; c && !seen.has(c); ) {
      seen.add(c)
      const t = this.superType(c)
      if (!t) return false
      if (!t.cls) return !this.program.isMissing(t) && !this.program.plus(selfType(cls))
      c = t.cls
    }
    return false
  }

  /** `on` is the class of the object. When it is abstract, only a single class below it can be the one. */
  private finish(res: ResolvedCall, found: Match[], call: CallData, m: MethodInfo, on?: ClassInfo): ResolvedCall {
    const doubt = res.doubt ?? (found.length > 1 ? 'overload' : undefined)
    for (const x of found) this.notePassed(x.method, call)
    const below = on && (on.abstract || on.kind === 'interface') ? this.program.implementersOf(on).filter((c) => !c.abstract && c.kind !== 'interface') : on ? [on] : []
    const [self] = below
    return { ...res, targets: found.map((x) => x.method), ...(self && below.length === 1 ? { selves: new Map(found.map((x) => [x.method, self])) } : {}), ret: found[0] ? this.returnType(found[0], call, m) : null, ...(doubt ? { doubt } : {}) }
  }
}

/** Names that a project is not expected to use for a class of its own. */
const KNOWN = new Set([...CONTAINERS, ...MAPS, ...SCALARS, ...TEXT_BUILDERS, 'Object', 'Objects', 'Arrays', 'Collections', 'Collectors', 'Math', 'System'])

const DATES = new Set(['LocalDate', 'LocalDateTime', 'LocalTime', 'Instant', 'ZonedDateTime', 'OffsetDateTime', 'Duration', 'Period', 'YearMonth'])
const kindOf = (base: string): string | undefined => (SCALARS.has(base) ? 'value' : DATES.has(base) ? base : MAPS.has(base) ? 'map' : CONTAINERS.has(base) && !SINGLE.has(base) ? 'many' : undefined)
const isFunction = (e: Expr | undefined): boolean => e?.k === 'lambda' || e?.k === 'ref'
const takesFunction = (t: RType | null): boolean => !t || (!t.dims && (t.cls ? t.cls.kind === 'interface' : !kindOf(BOXED[t.base] ?? t.base)))

const NO = -1
const UNSURE = 0
const LOOSE = 1
const EXACT = 2

/** A type argument that is not known: of a map, say. */
const UNKNOWN = libraryType('?')
const orNull = (t: RType | null | undefined): RType | null => (t && (t.cls || t.base !== '?') ? t : null)

const typeKey = (t: RType | null): string => (t ? `${t.cls?.id ?? t.base}${'[]'.repeat(t.dims)}` : '?')

export function accepts(method: MethodInfo, argc: number): boolean {
  if (argc < 0 || method.params.length === argc) return true
  return !!method.params.at(-1)?.varargs && argc >= method.params.length - 1
}

function elementOf(t: RType | null): RType | null {
  if (!t) return null
  if (t.dims) return { ...t, dims: t.dims - 1 }
  return !t.cls && CONTAINERS.has(t.base) ? orNull(t.args[0]) : null
}

const isMany = (t: RType | null): boolean => !!t && (t.dims > 0 || (!t.cls && (MAPS.has(t.base) || (CONTAINERS.has(t.base) && !SINGLE.has(t.base)))))

function dottedName(e: Expr): string | null {
  if (e.k === 'name') return e.name
  if (e.k !== 'field') return null
  const head = dottedName(e.obj)
  return head && `${head}.${e.name}`
}

function accessorField(name: string, argc: number): string | null {
  if (argc > 0) return null
  const m = /^(?:get|is)([A-Z].*)$/.exec(name)
  return m?.[1] ? m[1].charAt(0).toLowerCase() + m[1].slice(1) : name
}

/** Result of the methods that come with MyBatis-Plus. */
function libraryResultOf(name: string, entity: RType | null | undefined): RType | null {
  const shape = entity && plusResult(name)
  if (!shape) return null
  return shape === 'one' ? entity : libraryType(shape === 'list' ? 'List' : shape === 'page' ? 'Page' : 'Optional', [entity])
}

/** Result of the methods every Spring Data repository inherits. */
function repositoryResult(name: string, entity: RType | null): RType | null {
  if (!entity) return null
  if (/^(findById|findOne)$/.test(name)) return libraryType('Optional', [entity])
  if (/^(findAll|findAllById|saveAll|saveAllAndFlush)$/.test(name)) return libraryType('List', [entity])
  return /^(save|saveAndFlush|getById|getOne|getReferenceById)$/.test(name) ? entity : null
}
