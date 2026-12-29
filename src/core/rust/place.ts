// Follows a value through variables, arguments and helper functions, to the calls that it was made with.
import type { Expr, FunctionData } from './model'
import type { Program, RType, RustFunction, Scope } from './program'
import type { FunctionReader, Resolver, RustCall } from './resolver'

/** Index of a variable, or what a method is called on. */
export type Root = number | 'self'

/** A function that is read for one of its callers. */
export interface Place {
  in: FunctionReader
  /** The type it is called on if that says more than the function: "Self" in a function of a trait. */
  on?: RType | undefined
  /** What the caller hands over. */
  given?: ReadonlyMap<Root, Given>
}
interface Given {
  at: Place
  e: Expr
  /** Index of the call that hands it over. */
  before: number
}

/** What names mean there. */
export const scopeIn = ({ in: { scope, f }, on }: Place): Scope => {
  if (!on) return scope
  // impl<T: Route> Linked for T
  const name = f.impl?.data.type.name ?? ''
  return { ...scope, on, ...(scope.params?.has(name) ? { params: new Map([...scope.params, [name, on]]) } : {}) }
}

/** What had a part in making a value: a call, or something that stands under a path, such as a constant. */
export type Step = { at: Place; call: RustCall & { index: number }; path?: never } | { at: Place; path: string; call?: never }

/** Of functions that lead to each other; within one of them every value is made of earlier ones. */
const MAX_DEPTH = 12
/** Of one value: enough for the longest list of filters, and an end for what goes in circles. */
const MAX_STEPS = 1500
/** They make a value of its own: what is done to that does nothing to the first one. */
const COPIES = /^(?:clone|to_owned|cloned)$/
const NOTHING: ReadonlyMap<Root, number[]> = new Map()

export class Places {
  private readonly uses = new Map<FunctionData, ReadonlyMap<Root, number[]>>()

  constructor(
    private readonly program: Program,
    private readonly resolver: Resolver,
  ) {}

  of(f: RustFunction): Place {
    return { in: this.resolver.of(f) }
  }

  /** The place that a call leads to. */
  enter(at: Place, i: number, f: RustFunction): Place {
    const { data, on } = at.in.call(i)
    const called = this.program.strip(on)
    const isSelf = data.on?.k === 'self' || data.path?.startsWith('Self::')
    const given = new Map<Root, Given>()
    // Type::run(&self, sql)
    const first = data.args.length - f.data.params.length
    if (!data.ref) data.args.forEach((e, n) => given.set(n < first ? 'self' : n - first, { at, e, before: i }))
    if (data.on) given.set('self', { at, e: data.on, before: i })
    return { in: this.resolver.of(f), on: isSelf && at.on ? at.on : called?.item && called.item.kind !== 'trait' ? called : undefined, given }
  }

  /** The calls that a value was made with, in the order in which they are written: up to the one that uses it. `ends` says where to stop: before a call, or at it, when what it is made on is something else. */
  steps(at: Place, e: Expr | undefined, before = Infinity, ends: (call: RustCall) => 'before' | 'at' | false = () => false): Step[] {
    const out: Step[] = []
    const seen = new Map<Place, Set<string>>()
    let left = MAX_STEPS
    const isNew = (p: Place, key: string): boolean => {
      const known = seen.get(p) ?? new Set<string>()
      seen.set(p, known)
      if (known.has(key) || left-- <= 0) return false
      known.add(key)
      return true
    }

    const call = (p: Place, i: number, depth: number): void => {
      if (!isNew(p, `${i}`)) return
      const c = p.in.call(i)
      const end = ends(c)
      if (end === 'before') return
      const targets = c.data.ref || end ? [] : this.targets(p, c)
      if (!targets.length) {
        if (c.data.on && !end) value(p, c.data.on, depth, i)
        out.push({ at: p, call: { ...c, index: i } })
        return
      }
      for (const f of targets) {
        const to = this.enter(p, i, f)
        for (const r of f.data.returns) value(to, r, depth + 1, Infinity)
      }
    }

    /** What is done to a variable after it was made. */
    const changes = (p: Place, root: Root, depth: number, end: number): void => {
      if (depth > MAX_DEPTH || !isNew(p, `${root} before ${end}`)) return
      for (const i of this.usesIn(p.in.f.data).get(root) ?? []) {
        if (i >= end) return
        const c = p.in.call(i)
        const isChain = c.data.on && rootOf(p.in.f.data, c.data.on) === root
        const [f] = c.targets
        // add_filters(&mut query, filters)
        if (!isChain && f?.hasBody && c.targets.length === 1) {
          const first = c.data.args.length - f.data.params.length
          c.data.args.forEach((a, n) => a.k === 'local' && a.i === root && changes(this.enter(p, i, f), n < first ? 'self' : n - first, depth + 1, Infinity))
        } else if (isChain && f?.hasBody) changes(this.enter(p, i, f), 'self', depth + 1, Infinity)
        if (isChain) call(p, i, depth)
      }
    }

    const value = (p: Place, x: Expr | undefined, depth: number, end: number): void => {
      if (!x || depth > MAX_DEPTH) return
      switch (x.k) {
        case 'try':
        case 'elem':
        case 'part':
          return value(p, x.of, depth, end)
        case 'field': {
          // let (sql, values) = query.build(...);
          const of = x.of.k === 'local' ? p.in.f.data.locals[x.of.i]?.init : x.of
          return value(p, of?.k === 'tuple' ? of.of[Number(x.name)] : x.of, depth, end)
        }
        case 'path':
          return void (isNew(p, x.path) && out.push({ at: p, path: x.path }))
        case 'either':
        case 'tuple':
        case 'type':
          for (const o of x.of ?? []) value(p, o, depth, end)
          return
        case 'list':
          for (const o of [...(x.of ? [x.of] : []), ...(x.more ?? [])]) value(p, o, depth, end)
          return
        case 'closure':
          return value(p, x.value, depth, end)
        case 'self':
        case 'local': {
          const root = x.k === 'self' ? 'self' : x.i
          const from = p.given?.get(root)
          if (from) value(from.at, from.e, depth + 1, from.before)
          else if (x.k === 'local') value(p, p.in.f.data.locals[x.i]?.init, depth, end)
          return changes(p, root, depth, end)
        }
        case 'call':
          return call(p, x.i, depth)
      }
    }
    value(at, e, 0, before)
    return out
  }

  /** What a call runs. Of several implementations it is the one for the type that the caller hands over, or none. */
  private targets(at: Place, { targets, data }: RustCall): RustFunction[] {
    const own = targets.filter((f) => f.hasBody)
    if (own.length < 2) return own
    const type = data.on && this.typeOf(at, data.on)
    const f = type?.item && type.item.kind !== 'trait' ? this.program.method(type, data.name) : undefined
    return f?.hasBody ? [f] : []
  }

  /** The type of a value, by what the caller hands over. */
  private typeOf(at: Place, e: Expr): RType | undefined {
    const given = e.k === 'self' ? at.given?.get('self') : e.k === 'local' ? at.given?.get(e.i) : undefined
    const from = given && this.typeOf(given.at, given.e)
    return from?.item ? this.program.strip(from) : this.program.strip(e.k === 'self' && at.on ? at.on : at.in.typeOf(e))
  }

  /** The calls that are made on each variable of a function, or that get it as an argument. */
  private usesIn(f: FunctionData): ReadonlyMap<Root, number[]> {
    const known = this.uses.get(f)
    if (known) return known
    const uses = new Map<Root, number[]>()
    f.calls.forEach((c, i) => {
      const roots = new Set<Root>()
      const root = c.on && rootOf(f, c.on)
      if (root !== undefined) roots.add(root)
      for (const a of c.args) if (a.k === 'local') roots.add(a.i)
      for (const r of roots) uses.set(r, [...(uses.get(r) ?? []), i])
    })
    const is = uses.size ? uses : NOTHING
    this.uses.set(f, is)
    return is
  }
}

/** The parameter that a value is made of, if it is that of the function itself. */
export function givenRoot(f: FunctionData, e: Expr | undefined): Root | undefined {
  const root = e && rootOf(f, e)
  return typeof root === 'number' && root >= f.params.length ? givenRoot(f, f.locals[root]?.init) : root
}

/** What a chain of calls starts from. */
function rootOf(f: FunctionData, e: Expr): Root | undefined {
  let at: Expr | undefined = e
  while (at) {
    if (at.k === 'self') return 'self'
    if (at.k === 'local') return at.i
    if (at.k === 'try') at = at.of
    else if (at.k === 'call') {
      const call: FunctionData['calls'][number] | undefined = f.calls[at.i]
      at = call && !COPIES.test(call.name) ? call.on : undefined
    } else return undefined
  }
  return undefined
}
