// Puts together the addresses of axum routers, which may be built over several functions.
import type { EntryPoint } from '../code'
import type { Expr } from './model'
import type { ModuleInfo, Program, RustFunction, TypeInfo } from './program'
import type { Resolver, RustCall } from './resolver'
import type { Texts } from './text'
import { VERBS } from './verbs'

export interface RustEntry extends EntryPoint {
  method: RustFunction
  controller: ModuleInfo | TypeInfo
}
interface Handler {
  http: string
  method: RustFunction
}
interface Route extends Handler {
  path: string
}
/** What the parameters of a function hold, as far as they are routers. */
type Given = Map<number, Route[]>

/** Functions in functions; a router itself may be a chain of hundreds of calls. */
const MAX_DEPTH = 24
const joined = (a: string, b: string): string => (b === '/' || !b ? a || '/' : `${a.replace(/\/$/, '')}${b.startsWith('/') ? b : `/${b}`}`)
const isRouter = (call: RustCall): boolean => call.type?.name === 'Router' && !call.data.ref

export class Routes {
  /** Functions whose router is a part of another one. */
  private readonly used = new Set<RustFunction>()
  /** Calls of the function that is being read that a router was already put together from. */
  private seen = new Set<RustCall>()
  private readonly missing = new Map<string, RustFunction>()

  constructor(
    private readonly program: Program,
    private readonly resolver: Resolver,
    private readonly texts: Texts,
  ) {}

  /** Handlers that are not in the code, such as those of another library. */
  get unknown(): RustFunction[] {
    return [...this.missing.values()]
  }

  find(): RustEntry[] {
    const all = new Map<RustFunction, Route[]>()
    for (const f of this.program.functions) {
      const own = this.rootsOf(f)
      if (own.length) all.set(f, own)
    }
    const routes = new Map<string, Route>()
    for (const [f, own] of all) if (!this.used.has(f)) for (const r of own) routes.set(`${r.http} ${r.path} ${r.method.id}`, r)
    const list = [...routes.values()]
    const addresses = Map.groupBy(list, (r) => r.method)
    list.sort((a, b) => a.path.localeCompare(b.path, 'en') || a.http.localeCompare(b.http, 'en') || (a.method.id < b.method.id ? -1 : 1))
    return list.map(({ http, path, method }) => {
      // The same handler may answer at several addresses.
      const single = addresses.get(method)?.length === 1
      return { id: `ep:${method.id}${single ? '' : ` ${http} ${path}`}`, http, path, pathLiteral: !path.includes('${'), method, controller: method.owner }
    })
  }

  /** The routers that a function builds and that are not part of another router in it. */
  private rootsOf(f: RustFunction): Route[] {
    const calls = this.resolver.calls(f)
    const routers = calls.filter(isRouter)
    if (!routers.length) return this.returned(f, new Map(), 0)
    this.seen = new Set()
    const found = routers.map((c) => ({ c, routes: this.call(f, calls.indexOf(c), new Map(), 0) }))
    // Later ones contain the earlier ones.
    const parts = this.seen
    return found.flatMap(({ c, routes }) => (parts.has(c) ? [] : routes))
  }

  /** A function that hands on what another one has built, as part of something else. */
  private returned(f: RustFunction, given: Given, depth: number): Route[] {
    return /\bRouter\b/.test(JSON.stringify(f.data.ret ?? '')) ? f.data.returns.flatMap((r) => this.router(f, r, given, depth + 1)) : []
  }

  private router(f: RustFunction, e: Expr | undefined, given: Given, depth: number): Route[] {
    if (!e) return []
    const next = (x: Expr | undefined): Route[] => this.router(f, x, given, depth)
    switch (e.k) {
      case 'local':
        return given.get(e.i) ?? next(f.data.locals[e.i]?.init)
      case 'try':
      case 'elem':
      case 'part':
      case 'field':
        // let (router, state) = build();
        return next(e.of)
      case 'either':
        return distinct(e.of.flatMap(next))
      case 'tuple':
        return e.of.flatMap(next)
      case 'closure':
        return next(e.value)
      case 'call':
        return this.call(f, e.i, given, depth)
      default:
        return []
    }
  }

  private call(f: RustFunction, i: number, given: Given, depth: number): Route[] {
    const call = this.resolver.of(f).call(i)
    const { data, targets } = call
    const next = (x: Expr | undefined): Route[] => {
      // Only what is a router in the same function counts as a part of it.
      if (x?.k === 'call') this.seen.add(this.resolver.of(f).call(x.i))
      else if (x?.k === 'local') this.mark(f, x)
      return this.router(f, x, given, depth)
    }
    if (targets.length) {
      const base = data.on ? next(data.on) : []
      return distinct([...base, ...targets.flatMap((t) => this.inside(t, data.args.map(next), depth))])
    }
    if (!data.on) return data.args.flatMap(next)
    const base = next(data.on)
    const [first, second] = data.args
    switch (data.name) {
      case 'route':
      case 'route_service':
        return [...base, ...this.handlers(f, second, 0).map((h) => ({ ...h, path: this.path(f, first) }))]
      case 'nest':
      case 'nest_service': {
        const at = this.path(f, first)
        return [...base, ...next(second).map((r) => ({ ...r, path: joined(at, r.path) }))]
      }
      case 'merge':
        return [...base, ...next(first)]
      case 'fallback':
      case 'fallback_service': {
        const own = this.handlers(f, first, 0)
        return [...base, ...(own.length || data.name === 'fallback_service' ? own : this.handler(f, first).map((method) => ({ http: 'ANY', method }))).map((h) => ({ ...h, path: '/*' }))]
      }
      default:
        return base
    }
  }

  /** What a variable was made from has been used as well. */
  private mark(f: RustFunction, e: Expr): void {
    if (e.k === 'call') this.seen.add(this.resolver.of(f).call(e.i))
    else if (e.k === 'local') {
      const init = f.data.locals[e.i]?.init
      if (init) this.mark(f, init)
    } else if (e.k === 'either') for (const x of e.of) this.mark(f, x)
    else if (e.k === 'try' || e.k === 'field' || e.k === 'part') this.mark(f, e.of)
  }

  /** What another function returns, with the routers that it was given. */
  private inside(f: RustFunction, args: Route[][], depth: number): Route[] {
    if (depth > MAX_DEPTH) return []
    const seen = this.seen
    this.seen = new Set()
    const routes = this.returned(f, new Map(args.map((a, i) => [i, a])), depth)
    this.seen = seen
    if (routes.length) this.used.add(f)
    return routes
  }

  private path(f: RustFunction, e: Expr | undefined): string {
    const text = e && this.texts.of(f, e)
    return text?.split('\u0001')[0] ?? `/\${${e?.k === 'path' ? e.path : 'path'}}`
  }

  // --- handlers ------------------------------------------------------------------------------------------------

  /** get(list).post(create) */
  private handlers(f: RustFunction, e: Expr | undefined, depth: number): Handler[] {
    if (!e || depth > MAX_DEPTH) return []
    const next = (x: Expr | undefined): Handler[] => this.handlers(f, x, depth)
    if (e.k === 'local') return next(f.data.locals[e.i]?.init)
    if (e.k === 'either') return e.of.flatMap(next)
    if (e.k !== 'call') return []
    const { data, targets } = this.resolver.of(f).call(e.i)
    const base = data.on ? next(data.on) : []
    if (targets.length) return [...base, ...targets.flatMap((t) => t.data.returns.flatMap((r) => this.handlers(t, r, depth + 1)))]
    if (!VERBS.has(data.name)) return data.on ? base : data.args.flatMap(next)
    const verbs = data.name === 'on' ? this.filter(f, data.args[0]) : [data.name.toUpperCase()]
    const own = this.handler(f, data.args.at(-1))
    return [...base, ...verbs.flatMap((http) => own.map((method) => ({ http, method })))]
  }

  /** MethodFilter::GET.or(MethodFilter::POST) */
  private filter(f: RustFunction, e: Expr | undefined): string[] {
    if (e?.k === 'path') return [e.path.slice(e.path.lastIndexOf(':') + 1)]
    if (e?.k === 'either') return e.of.flatMap((x) => this.filter(f, x))
    const data = e?.k === 'call' ? f.data.calls[e.i] : undefined
    return data ? [data.on, ...data.args].flatMap((x) => this.filter(f, x)) : []
  }

  private handler(f: RustFunction, e: Expr | undefined): RustFunction[] {
    if (e?.k === 'local') return this.handler(f, f.data.locals[e.i]?.init)
    if (e?.k !== 'call') return []
    const { data, targets, external } = this.resolver.of(f).call(e.i)
    if (data.ref) return targets.length ? targets : [this.placeholder(f, external ?? data.path ?? data.name, data.line)]
    // handler.layer(...) or with_audit(handler)
    const inner = data.on ? this.handler(f, data.on) : data.args.flatMap((a) => this.handler(f, a))
    return inner.length ? inner : targets
  }

  private placeholder(f: RustFunction, path: string, line: number): RustFunction {
    const id = `${f.id}::${path}`
    let is = this.missing.get(id)
    if (!is) {
      const at = { line, start: line, endLine: line, hasBody: false }
      is = { id, name: path.slice(path.lastIndexOf(':') + 1), owner: f.owner, module: f.module, file: f.file, ...at, data: { name: path, ...at, params: [], locals: [], calls: [], returns: [] } }
      this.missing.set(id, is)
    }
    return is
  }
}

const distinct = (routes: Route[]): Route[] => [...new Map(routes.map((r) => [`${r.http} ${r.path} ${r.method.id}`, r])).values()]
