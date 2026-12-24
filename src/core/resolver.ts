import { isPublishing, Listeners } from './events'
import type { CallData, Expr } from './model'
import { bindingsOf, libraryType, selfType, type ClassInfo, type MethodInfo, type Program, type RType } from './program'

const JDBC_TYPES = new Set(['JdbcTemplate', 'NamedParameterJdbcTemplate', 'JdbcClient', 'EntityManager', 'SqlSession', 'SqlSessionTemplate'])
const JDBC_READ = /^(query|find|get|select|createQuery|createNativeQuery)/
/** EntityManager methods that take an entity or its class. */
const ENTITY_CALLS = new Set(['persist', 'merge', 'remove', 'refresh', 'lock', 'find', 'getReference'])
export const WRITE_NAME = /^(save|delete|remove|insert|update|persist|merge|create|add|modify|batchUpdate|execute|flush)/

const CONTAINERS = new Set([
  'List', 'ArrayList', 'LinkedList', 'Set', 'HashSet', 'LinkedHashSet', 'SortedSet', 'TreeSet', 'Collection', 'Iterable', 'Iterator', 'Queue', 'Deque',
  'Stream', 'Optional', 'Page', 'Slice', 'Flux', 'Mono', 'ResponseEntity', 'HttpEntity', 'CompletableFuture', 'Future', 'Supplier', 'ObjectProvider',
])
const MAPS = new Set(['Map', 'HashMap', 'LinkedHashMap', 'TreeMap', 'SortedMap', 'ConcurrentHashMap', 'ConcurrentMap', 'EnumMap'])
const TO_ELEMENT = new Set([
  'get', 'getFirst', 'getLast', 'orElse', 'orElseGet', 'orElseThrow', 'next', 'getBody', 'remove', 'poll', 'pop', 'join', 'block', 'getIfAvailable', 'getObject',
])
const TO_SAME = new Set(['filter', 'sorted', 'distinct', 'limit', 'skip', 'peek', 'or', 'takeWhile', 'dropWhile', 'subList', 'onErrorResume', 'switchIfEmpty'])
const TO_OPTIONAL = new Set(['findFirst', 'findAny', 'min', 'max', 'reduce'])
const TO_LIST = new Set(['toList', 'getContent', 'reversed'])
const FACTORIES = new Set(['of', 'ofNullable', 'asList', 'ok', 'body', 'just', 'singletonList', 'completedFuture'])

/** What Lombok's builder() returns: every method but build() returns the builder. */
const BUILDER = '$Builder'

const NUMERIC = ['byte', 'short', 'char', 'int', 'long', 'float', 'double']
const BOXED: Record<string, string> = {
  Byte: 'byte', Short: 'short', Character: 'char', Integer: 'int', Long: 'long', Float: 'float', Double: 'double', Boolean: 'boolean',
}
const SCALARS = new Set([...NUMERIC, 'boolean', 'String'])
const VAGUE_EVENTS = new Set(['Object', 'ApplicationEvent', 'Serializable'])
const SUPERTYPES_OF_ANYTHING = new Set(['Object', 'Serializable', 'Comparable', 'Cloneable'])

export type Terminal =
  | { kind: 'jdbc'; api: string; op: 'read' | 'write' | 'unknown'; sql?: string; entity?: ClassInfo }
  /** The type belongs to the project's packages but its source was not found. */
  | { kind: 'missing'; type: string; fqn: string }
  | { kind: 'mapper' | 'repository'; cls: ClassInfo; decl?: MethodInfo }

export type Doubt = 'multipleImpl' | 'overload' | 'ambiguousClass'

/** What a call site leads to: project methods and/or a data access endpoint. */
export interface ResolvedCall {
  name: string
  line: number
  targets: MethodInfo[]
  terminal?: Terminal
  /** Set when the target is a guess among several. */
  doubt?: Doubt
  /** Only the declaration was found, no implementation. */
  noImpl?: boolean
  /** The receiver's type could not be inferred, so the call leads nowhere on the map. */
  unknownReceiver?: boolean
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

  private listeners?: Listeners

  constructor(private readonly program: Program) {}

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

  // --- expression types ----------------------------------------------------------------------------

  /** Type of an expression, as far as it can be told without a full type checker. */
  private typeOf(e: Expr | undefined, m: MethodInfo): RType | null {
    if (!e) return null
    switch (e.k) {
      case 'this':
        return selfType(m.owner)
      case 'super':
        return this.superType(m.owner, e.of)
      case 'local':
        return this.localType(m, e.i)
      case 'name': {
        const field = this.program.fieldType(m.owner, e.name)
        if (field) return field
        const r = this.program.resolveName(e.name, m.owner)
        if (r.cls || r.fqn) return { ...libraryType(e.name), ...r }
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
        if (!dotted) return null
        const r = this.program.resolveName(dotted, m.owner)
        return r.cls ? { ...libraryType(e.name), ...r } : /^[A-Z]/.test(e.name) ? libraryType(e.name) : null
      }
      case 'call':
        return this.call(m, e.i).ret
      case 'type':
        return this.program.resolveType(e.type, m.owner, m)
      case 'elem':
        return elementOf(this.typeOf(e.of, m))
      default:
        return null
    }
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
    if (local?.type) t = this.program.resolveType(local.type, m.owner, m)
    else if (local?.init) t = this.typeOf(local.init, m)
    else if (local?.each) t = elementOf(this.typeOf(local.each, m))
    else if (local?.lambda) {
      const receiver = this.typeOf(m.calls[local.lambda.call]?.obj, m)
      if (receiver && !receiver.cls && !receiver.dims) {
        if (CONTAINERS.has(receiver.base)) t = receiver.args[0] ?? null
        else if (MAPS.has(receiver.base)) t = receiver.args[local.lambda.pos] ?? null
      }
    }
    memo[i] = t
    return t
  }

  /** Result type of the library methods that pass element types along. */
  private libraryResult(on: RType, call: CallData, m: MethodInfo): RType | null {
    const { name } = call
    const [element] = on.args
    if (on.dims) return null
    if (on.base === BUILDER) return name === 'build' ? (element ?? null) : on
    if (MAPS.has(on.base)) {
      const [key, value] = on.args
      if (['get', 'getOrDefault', 'remove', 'computeIfAbsent'].includes(name)) return value ?? null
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
    if (!CONTAINERS.has(on.base) || !element) return null
    if (TO_ELEMENT.has(name)) return element
    if (TO_SAME.has(name)) return on
    if (TO_OPTIONAL.has(name)) return libraryType('Optional', [element])
    if (TO_LIST.has(name)) return libraryType('List', [element])
    if (name === 'stream' || name === 'parallelStream') return libraryType('Stream', [element])
    if (name === 'iterator') return libraryType('Iterator', [element])
    if (name === 'collect') {
      const collector = call.args[0]?.k === 'call' ? m.calls[call.args[0].i]?.name : undefined
      return collector && /^to(Unmodifiable)?(List|Set)$/.test(collector) ? libraryType('List', [element]) : null
    }
    if (name === 'map' || name === 'flatMap' || name === 'mapToObj') {
      const fn = call.args[0]
      const out = fn?.k === 'lambda' ? this.typeOf(fn.body, m) : fn?.k === 'ref' ? this.call(m, fn.i).ret : null
      if (!out) return null
      return name === 'flatMap' ? libraryType(on.base, out.args) : libraryType(on.base, [out])
    }
    return null
  }

  // --- methods ---------------------------------------------------------------------------------------

  /** Methods a call by this name can mean, overridden declarations removed, narrowed by argument types. */
  private matches(on: RType, call: CallData, m: MethodInfo, bodyOnly = false): Match[] {
    const found: Match[] = []
    const signatures = new Set<string>()
    for (const t of this.program.lineage(on)) {
      const bindings = bindingsOf(t)
      for (const method of t.cls?.methods ?? []) {
        if (method.name !== call.name || (bodyOnly && !method.hasBody)) continue
        // Compare parameters after substitution: save(Foo) overrides save(T) of Base<Foo>.
        const signature = method.params.map((p) => this.program.resolveType(p.type, method.owner, method, bindings).base).join(',')
        if (signatures.has(signature)) continue
        signatures.add(signature)
        if (accepts(method, call.argc)) found.push(bindings ? { method, bindings } : { method })
      }
    }
    return this.narrow(found, call, m)
  }

  private narrow(found: Match[], call: CallData, m: MethodInfo): Match[] {
    if (found.length < 2) return found
    const exact = found.filter((x) => x.method.params.length === call.argc)
    let pool = exact.length ? exact : found
    if (pool.length < 2 || call.argc < 0) return pool
    const args = call.args.map((a) => this.typeOf(a, m))
    const paramOf = (x: Match, i: number): RType | null => {
      const p = x.method.params[i]
      return p ? this.program.resolveType(p.type, x.method.owner, x.method, x.bindings) : null
    }
    const fit = (x: Match): number[] => args.map((a, i) => this.fit(a, paramOf(x, i)))
    pool = pool.filter((x) => !fit(x).includes(NO))
    if (pool.length < 2) return pool.length ? pool : found
    // Only a full set of known argument types can single out one overload.
    const scored = pool.map((x) => ({ x, fits: fit(x) }))
    const differs = (i: number): boolean => new Set(pool.map((x) => typeKey(paramOf(x, i)))).size > 1
    if (args.some((_, i) => differs(i) && scored.every((s) => s.fits[i] === UNSURE))) return pool
    const total = (s: { fits: number[] }): number => s.fits.reduce((a, b) => a + b, 0)
    const best = Math.max(...scored.map(total))
    return scored.filter((s) => total(s) === best).map((s) => s.x)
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
    return UNSURE
  }

  private returnType(x: Match): RType | null {
    const { method } = x
    if (method.name === '<init>' || !method.ret || method.ret === 'void') return null
    return this.program.resolveType(method.ret, method.owner, method, x.bindings)
  }

  // --- calls -------------------------------------------------------------------------------------------

  private resolve(call: CallData, m: MethodInfo): ResolvedCall {
    const res: ResolvedCall = { name: call.name, line: call.line, targets: [], ret: null }
    if (!call.obj) return this.resolveUnqualified(call, m, res)
    const on = this.typeOf(call.obj, m)
    if (!on) return { ...res, unknownReceiver: true }
    if (call.obj.k === 'super') return this.finish(res, this.matches(on, call, m, true))
    return this.resolveOn(on, call, m, res)
  }

  /** foo(): a method of this class, of an enclosing class, or a static import. */
  private resolveUnqualified(call: CallData, m: MethodInfo, res: ResolvedCall): ResolvedCall {
    for (let c: ClassInfo | undefined = m.owner; c; c = this.program.outerOf(c)) {
      const self = selfType(c)
      if (this.matches(self, call, m).length) return this.resolveOn(self, call, m, res)
    }
    const { statics, staticStars } = m.owner.unit
    const named = statics[call.name]
    for (const owner of named ? [named] : staticStars) {
      const [cls] = this.program.classesNamed(owner)
      if (cls && this.matches(selfType(cls), call, m).length) return this.resolveOn(selfType(cls), call, m, res)
    }
    return res
  }

  private resolveOn(on: RType, call: CallData, m: MethodInfo, res: ResolvedCall): ResolvedCall {
    const { program } = this
    const { cls } = on
    if (on.dims) return res
    if (!cls) {
      if (JDBC_TYPES.has(on.base)) {
        const op = JDBC_READ.test(call.name) ? 'read' : WRITE_NAME.test(call.name) ? 'write' : 'unknown'
        const { sql } = call
        const entity = on.base === 'EntityManager' && ENTITY_CALLS.has(call.name) ? this.entityOf(this.typeOf(call.args[0], m)) : undefined
        return { ...res, terminal: { kind: 'jdbc', api: on.base, op, ...(sql && !on.base.startsWith('SqlSession') ? { sql } : {}), ...(entity ? { entity } : {}) } }
      }
      if (isPublishing(on.base, call.name)) return { ...res, ...this.publish(call, m) }
      if (program.isMissing(on)) return { ...res, terminal: { kind: 'missing', type: on.base, fqn: on.fqn ?? on.base } }
      if (on.typeVar) return { ...res, unknownReceiver: true }
      return { ...res, ret: this.libraryResult(on, call, m) }
    }
    if (on.candidates) res = { ...res, doubt: 'ambiguousClass', candidates: on.candidates }
    const role = program.role(cls)
    const declared = this.matches(on, call, m)
    if (role === 'mapper' || role === 'repository') {
      const [first] = declared
      const ret = first ? this.returnType(first) : role === 'repository' ? repositoryResult(call.name, program.repositoryEntity(cls)) : null
      return { ...res, terminal: { kind: role, cls, ...(first ? { decl: first.method } : {}) }, ret }
    }
    if (!declared.length) {
      if ((call.name === 'builder' || call.name === 'toBuilder') && !call.argc && program.hasAnnotation(cls, 'Builder', 'SuperBuilder')) return { ...res, ret: libraryType(BUILDER, [on]) }
      // Accessors generated by Lombok or a record have no source; the field gives their type.
      const field = accessorField(call.name, call.argc)
      return { ...res, ret: field ? (program.fieldType(cls, field) ?? program.fieldType(cls, call.name)) : null }
    }
    if (cls.kind !== 'interface') {
      const concrete = declared.filter((x) => x.method.hasBody)
      if (concrete.length) return this.finish(res, concrete)
    }
    return this.dispatch(cls, declared, call, m, res)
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

  /** The entity of an object, or of its class: find(Order.class, id). */
  private entityOf(t: RType | null): ClassInfo | undefined {
    const cls = t?.base === 'Class' && !t.cls ? t.args[0]?.cls : t?.cls
    return cls && this.program.role(cls) === 'entity' ? cls : undefined
  }

  /** An interface or abstract method: look for implementations. */
  private dispatch(cls: ClassInfo, declared: Match[], call: CallData, m: MethodInfo, res: ResolvedCall): ResolvedCall {
    const ret = declared[0] ? this.returnType(declared[0]) : null
    const all = this.program.implementersOf(cls)
    const concrete = all.filter((c) => !c.abstract)
    const targets = new Map<MethodInfo, Match>()
    let overload = false
    for (const c of concrete.length ? concrete : all) {
      const found = this.matches(selfType(c), call, m, true)
      if (found.length > 1) overload = true
      for (const x of found) targets.set(x.method, x)
    }
    if (targets.size) {
      const several = new Set([...targets.keys()].map((t) => t.owner)).size > 1
      const doubt = res.doubt ?? (several ? 'multipleImpl' : overload ? 'overload' : undefined)
      return { ...res, targets: [...targets.keys()], ret, ...(doubt ? { doubt } : {}) }
    }
    const done = this.finish(res, declared)
    return declared.some((x) => x.method.hasBody) ? done : { ...done, noImpl: true }
  }

  private finish(res: ResolvedCall, found: Match[]): ResolvedCall {
    const doubt = res.doubt ?? (found.length > 1 ? 'overload' : undefined)
    return { ...res, targets: found.map((x) => x.method), ret: found[0] ? this.returnType(found[0]) : null, ...(doubt ? { doubt } : {}) }
  }
}

const NO = -1
const UNSURE = 0
const LOOSE = 1
const EXACT = 2

const typeKey = (t: RType | null): string => (t ? `${t.cls?.id ?? t.base}${'[]'.repeat(t.dims)}` : '?')

export function accepts(method: MethodInfo, argc: number): boolean {
  if (argc < 0 || method.params.length === argc) return true
  return !!method.params.at(-1)?.varargs && argc >= method.params.length - 1
}

function elementOf(t: RType | null): RType | null {
  if (!t) return null
  if (t.dims) return { ...t, dims: t.dims - 1 }
  return !t.cls && CONTAINERS.has(t.base) ? (t.args[0] ?? null) : null
}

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

/** Result of the methods every Spring Data repository inherits. */
function repositoryResult(name: string, entity: RType | null): RType | null {
  if (!entity) return null
  if (/^(findById|findOne)$/.test(name)) return libraryType('Optional', [entity])
  if (/^(findAll|findAllById|saveAll|saveAllAndFlush)$/.test(name)) return libraryType('List', [entity])
  return /^(save|saveAndFlush|getById|getOne|getReferenceById)$/.test(name) ? entity : null
}
