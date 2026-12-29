// Works out what the calls of a function mean, by following the types of what they are made on.
import type { Call } from '../call-graph'
import type { OwnerInfo } from '../code'
import { isDieselQuery } from './diesel'
import { elementOf, givenBy, isWrapper, LIBRARY, make, partOf, resultOf, returnOf, unwrapped } from './library'
import type { CallData, Expr, TypeData } from './model'
import { hasMore, inside, isConst, isFunction, isModule, isType, type Program, type RType, type RustFunction, type Scope } from './program'
import { isAnyEntity, ormOfRow, ormStart } from './sea-orm-types'
import { takesHandler } from './verbs'

export interface RustCall extends Call<RustFunction> {
  data: CallData
  /** Full path of a function of a library, or of a macro. */
  external?: string
  /** What a function is called on, if that is known. */
  on?: RType
  /** Functions of this name exist, but not known is on what it is called. */
  unknownReceiver?: true
  /** The trait that nothing implements. */
  noImpl?: true
  /** What it returns. */
  type?: RType | undefined
}

/** Functions that they get run later, for other calls than the one that is being read. */
const KEEPS = /^(?:fallback|fallback_service|method_not_allowed_fallback|from_fn|from_fn_with_state|from_extractor|from_extractor_with_state|with_graceful_shutdown)$/
const TEXT = make('String')

/** What the derives of Diesel add: Order::query(), Order::as_select(). */
function ofDiesel(t: RType, name: string): RType | undefined {
  if (!t.item?.data.derives?.some((d) => /^(?:HasQuery|Selectable|Identifiable|Associations)$/.test(d))) return undefined
  if (name === 'query') return make('DieselQuery', t)
  if (name === 'as_select' || name === 'as_returning') return make('Selection', t)
  return name === 'belonging_to' || name === 'table' ? make('DieselQuery') : undefined
}

/** The calls of a function, each worked out once. */
export class Resolver {
  private readonly known = new Map<RustFunction, FunctionReader>()

  constructor(readonly program: Program) {}

  of(f: RustFunction): FunctionReader {
    let reader = this.known.get(f)
    if (!reader) this.known.set(f, (reader = new FunctionReader(this.program, f)))
    return reader
  }

  calls(f: RustFunction): RustCall[] {
    const reader = this.of(f)
    return f.data.calls.map((_, i) => reader.call(i))
  }
}

export class FunctionReader {
  readonly scope: Scope
  private readonly locals = new Map<number, RType | undefined>()
  private readonly calls = new Map<number, RustCall>()
  /** Handed to something that runs them later. */
  private readonly kept: Set<number>

  constructor(
    private readonly program: Program,
    readonly f: RustFunction,
  ) {
    this.scope = program.scopeOf(f)
    this.kept = new Set(f.data.calls.filter((c) => !c.ref && (KEEPS.test(c.name) || (c.macro && c.name === 'routes') || takesHandler(c, f.data))).flatMap((c) => c.args.flatMap((a) => (a.k === 'call' && f.data.calls[a.i]?.ref ? [a.i] : []))))
  }

  /** Whether a function is handed to the router, which is no call of it. */
  isKept(i: number): boolean {
    return this.kept.has(i)
  }

  // --- types of values -------------------------------------------------------------------------------------------

  typeOf(e: Expr | undefined): RType | undefined {
    const { program, scope } = this
    switch (e?.k) {
      case 'self':
        return scope.on
      case 'local':
        return this.local(e.i)
      case 'path':
        return this.path(e.path)
      case 'field': {
        const on = this.typeOf(e.of)
        return on === LIBRARY ? on : (program.field(on, e.name) ?? (on && !program.strip(on)?.item && !/^\W/.test(on.name) ? LIBRARY : undefined))
      }
      case 'call':
        return this.call(e.i).type
      case 'try':
        return unwrapped(program.strip(this.typeOf(e.of)))
      case 'elem':
        return elementOf(program.strip(this.typeOf(e.of)))
      case 'part':
        return this.part(this.typeOf(e.of), e.name, e.at)
      case 'type':
        return program.type(e.type, scope)
      case 'text':
      case 'file':
        return TEXT
      case 'join': {
        const all = e.of.map((x) => this.typeOf(x))
        return all.find((t) => t?.name === 'String') ?? all[0]
      }
      case 'tuple':
        return { name: '()', args: e.of.map((x) => this.typeOf(x)) }
      case 'list':
        return make('Vec', this.typeOf(e.of))
      case 'either': {
        const all = e.of.flatMap((x) => this.typeOf(x) ?? [])
        return all.find((t) => t.item) ?? all.find((t) => t.args.some(Boolean)) ?? all[0]
      }
      case 'given':
        return this.givenTo(e.call, e.arg, e.at)
      case 'closure':
        return make('fn', this.typeOf(e.value))
      default:
        return undefined
    }
  }

  private local(i: number): RType | undefined {
    if (this.locals.has(i)) return this.locals.get(i)
    this.locals.set(i, undefined)
    const l = this.f.data.locals[i]
    const said = l?.type && this.program.type(l.type, this.scope)
    const found = l?.init && (!said || said.args.some((a) => !a)) ? this.typeOf(l.init) : undefined
    // let rows: Vec<_> = ...
    const is = said ? (found?.name === said.name ? found : said) : found
    this.locals.set(i, is)
    return is
  }

  /** What a closure gets from the function that it is handed to. */
  private givenTo(i: number, arg: number, at: number): RType | undefined {
    const { program, scope, f } = this
    const data = f.data.calls[i]
    if (!data) return undefined
    const on = data.on && this.typeOf(data.on)
    if (data.on && !on) return undefined
    const found = on ? this.lookUp(on, data.name) : program.value(data.path ?? '', scope)
    if (isFunction(found)) {
      const type = program.strip(program.type(found.data.params[arg], program.scopeOf(found)))
      return type?.name === 'fn' ? type.args[at + 1] : undefined
    }
    if (on) return givenBy(program.strip(on) ?? on, data.name, at, () => this.typeOf(data.args[0]))
    return found && 'external' in found ? LIBRARY : undefined
  }

  private path(path: string): RType | undefined {
    const { program, scope } = this
    if (path === 'None') return make('Option')
    const found = program.value(path, scope)
    if (isConst(found)) return program.type(found.const.type, { module: found.module, on: found.on })
    if (isType(found)) return { name: found.name, args: [], item: found }
    if (found && 'variant' in found) return { name: found.of.name, args: [], item: found.of }
    if (found && 'external' in found) return LIBRARY
    return undefined
  }

  private part(t: RType | undefined, pattern: string, at: string): RType | undefined {
    const { program, scope } = this
    if (/^(?:Some|Ok|Err)$/.test(pattern)) return partOf(program.strip(t), pattern)
    const found = program.value(pattern, scope) ?? program.find(pattern, scope.module, 'type')
    if (found && 'variant' in found) {
      const type = found.of.data.variants?.get(found.variant)?.get(String(at))
      const on = program.strip(t)
      return program.type(type, inside(on?.item === found.of ? on : { name: found.of.name, args: [], item: found.of }))
    }
    if (isType(found)) return program.field(t?.item === found ? t : { name: found.name, args: [], item: found }, at)
    if (pattern === 'Self') return program.field(t, at)
    return partOf(t, pattern.slice(pattern.lastIndexOf(':') + 1))
  }

  // --- calls ---------------------------------------------------------------------------------------------------------

  call(i: number): RustCall {
    const known = this.calls.get(i)
    if (known) return known
    const data = this.f.data.calls[i] as CallData
    const call: RustCall = { name: data.name, line: data.line, targets: [], data }
    this.calls.set(i, call)
    if (data.macro) this.macro(call)
    else if (data.path === undefined) this.method(call)
    else this.named(call, data.path)
    return call
  }

  private readonly given = (data: CallData): (RType | undefined)[] => (data.types ?? []).map((t) => this.program.type(t, this.scope))
  private readonly args = (data: CallData): (RType | undefined)[] => data.args.map((a) => this.typeOf(a))

  private macro(call: RustCall): void {
    const { data } = call
    const found = this.program.find(data.path ?? '', this.scope.module, 'value')
    call.external = found && 'external' in found ? found.external : (data.path ?? '')
    call.type = data.name.startsWith('query') ? make('SqlQuery', this.given(data)[0] ?? LIBRARY) : LIBRARY
  }

  private named(call: RustCall, path: string): void {
    const { program, scope } = this
    const { data } = call
    const found = program.value(path, scope)
    let type: RType | undefined
    if (isFunction(found)) {
      const owner = path.slice(0, Math.max(0, path.lastIndexOf('::')))
      // Trait::run(&service)
      const on = isModule(found.owner) ? undefined : (owner === 'Self' ? scope.on : (scope.params?.get(owner) ?? program.type({ name: owner }, scope)))
      const receiver = on?.item?.kind === 'trait' && found.data.method && data.args[0] ? (program.strip(this.typeOf(data.args[0])) ?? on) : on
      const own = receiver && receiver !== on ? (program.method(receiver, found.name) ?? found) : found
      if (receiver) call.on = receiver
      this.target(call, own, receiver, data.args[0])
      type = this.returned(own, receiver, data)
    } else if (isType(found)) type = { name: found.name, args: [], item: found }
    else if (isConst(found)) type = program.type(found.const.type, { module: found.module, on: found.on })
    else if (found && 'variant' in found) type = { name: found.of.name, args: [], item: found.of }
    else {
      const external = found && 'external' in found ? found.external : path
      call.external = external
      const of = program.type({ name: path.slice(0, Math.max(0, path.lastIndexOf('::'))) }, scope)
      // User::find_by_id(...), which a derive has added.
      type = of && isAnyEntity(of) ? ormStart(of, data.name, make) : of?.item && of.item.kind !== 'external' && hasMore(of.item) ? (ofDiesel(of, data.name) ?? ormStart(of, data.name, make) ?? { ...of, guess: true }) : returnOf(external, this.args(data), this.given(data))
      if (!isDieselQuery(type) && /(?:^|::)query(?:_as|_scalar)?(?:_with)?$/.test(external)) type = make('SqlQuery', data.name.startsWith('query_as') || data.name.startsWith('query_scalar') ? this.given(data).at(-1) : LIBRARY)
    }
    // A table or a column of Diesel is written like the name of a function.
    call.type = data.ref && !isType(found) && !isConst(found) ? make('fn', type) : type
  }

  /** The function of the project that a method call means, if it means one. */
  private lookUp(on: RType, name: string): RustFunction | undefined {
    const { program } = this
    if (on === LIBRARY) return program.extension(name)
    const behind = program.strip(on) ?? on
    return program.method(on, name) ?? (!behind.item && isWrapper(behind) ? program.method(behind.args[0], name) : undefined)
  }

  private method(call: RustCall): void {
    const { program } = this
    const { data } = call
    const on = this.typeOf(data.on)
    if (!on) {
      if (program.methodsByName.has(data.name)) call.unknownReceiver = true
      return
    }
    call.on = on
    const found = this.lookUp(on, data.name)
    if (found) {
      this.target(call, found, on, data.on)
      call.type = this.returned(found, program.strip(on), data)
      return
    }
    const behind = program.strip(on) ?? on
    // Anything that has a trait of a library may be something of the project.
    if (behind.dyn && !behind.item && program.methodsByName.has(data.name)) call.unknownReceiver = true
    const row = behind.item && ormOfRow(behind, data.name, this.args(data), make)
    // What a macro has added to a type of the project, or a lock was asked for.
    if (row) call.type = row
    else if (behind.item && behind.item.kind !== 'external' && !isDieselQuery(behind)) call.type = /^(?:clone|as_ref|as_mut|borrow|to_owned|by_ref|deref|unwrap|expect)$/.test(data.name) ? on : hasMore(behind.item) ? { ...behind, guess: true } : undefined
    else call.type = resultOf(behind, { name: data.name, types: this.given(data), args: this.args(data) })
  }

  /** What a function of its own types is asked for: page::<Order>(q), or what it is given says so: fn page<Q: QuerySelect>(q: Q) -> (Q, bool). */
  private typeArgs({ data: { bounds, params, ret } }: RustFunction, data: CallData): (RType | undefined)[] {
    const said = this.given(data)
    if (said.length || !bounds?.size || !ret) return said
    const first = data.args.length - params.length
    return [...bounds.keys()].map((name) => {
      if (!isNamed(ret, name)) return undefined
      for (const [i, p] of params.entries()) {
        const found = p && isNamed(p, name) && data.args[i + first] ? matching(p, this.typeOf(data.args[i + first]), name) : undefined
        if (found && found !== LIBRARY) return found
      }
      return undefined
    })
  }

  private returned(f: RustFunction, on: RType | undefined, data: CallData): RType | undefined {
    const { program } = this
    if (!f.data.ret) return make('()')
    const scope = program.scopeOf(f, this.typeArgs(f, data))
    // Through an impl the type arguments are those of the object, and "Self" is what it was called on.
    if (on && !isModule(f.owner) && (on.item === f.owner || (f.owner.kind === 'external' && f.owner.name === on.name))) {
      scope.on = on.item?.kind === 'trait' ? on : { ...on, args: on.args.length ? on.args : (f.on?.args ?? []) }
      f.impl?.data.type.args?.forEach((a, i) => scope.params?.has(a.name) && on.args[i] && scope.params.set(a.name, on.args[i]))
    } else if (on && f.owner !== on.item && f.data.ret) scope.on = on
    return program.type(f.data.ret, scope)
  }

  /** What runs: the function itself, or what implements it. */
  private target(call: RustCall, f: RustFunction, on: RType | undefined, receiver: Expr | undefined): void {
    const { program } = this
    const at = program.strip(on)
    if (isModule(f.owner) || f.owner.kind !== 'trait' || (at?.item && at.item.kind !== 'trait')) {
      call.targets.push(f)
      return
    }
    const all = program.implementations(f)
    const targets = [...new Set(all.values())]
    if (!targets.length) {
      call.targets.push(f)
      if (!f.hasBody) call.noImpl = true
      return
    }
    call.targets.push(...targets)
    if (targets.length === 1) return
    call.doubt = 'multipleImpl'
    const field = receiver?.k === 'field' ? this.program.strip(this.typeOf(receiver.of))?.item : undefined
    if (field && receiver?.k === 'field') call.choice = { key: `${field.id}.${receiver.name}`, methods: new Map([...all].map(([owner, own]): [OwnerInfo, RustFunction[]] => [owner, [own]])) }
  }
}

const isNamed = (t: TypeData, name: string): boolean => t.name === name || !!t.args?.some((a) => isNamed(a, name))

/** What stands for a name: Order for "T" of Option<T>, if Option<Order> is given. */
function matching(t: TypeData, given: RType | undefined, name: string): RType | undefined {
  if (!given || t.name === name) return given
  if (given.name !== t.name.slice(t.name.lastIndexOf(':') + 1)) return undefined
  for (const [i, a] of (t.args ?? []).entries()) {
    const found = isNamed(a, name) ? matching(a, given.args[i], name) : undefined
    if (found) return found
  }
  return undefined
}
