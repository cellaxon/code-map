// Puts together the addresses of axum routers, which may be built over several functions.
import type { EntryPoint } from '../code'
import type { Expr, TypeData } from './model'
import type { ModuleInfo, Program, RType, RustFunction, TypeInfo } from './program'
import type { Resolver, RustCall } from './resolver'
import type { Texts } from './text'
import { ROUTERS, verbOf, VERBS } from './verbs'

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
/** What the parameters of a function hold: a router, or something of a certain type. */
type Given = Map<number, { routes: Route[]; type?: RType | undefined }>

/** Functions in functions; a router itself may be a chain of hundreds of calls. */
const MAX_DEPTH = 24
const joined = (a: string, b: string): string => (b === '/' || !b ? a || '/' : `${a.replace(/\/$/, '')}${b.startsWith('/') ? b : `/${b}`}`)
const isRouter = (call: RustCall): boolean => ROUTERS.has(call.type?.name ?? '') && !call.data.ref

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
    const returned = this.returned(f, new Map(), 0)
    if (!routers.length) return returned
    this.seen = new Set()
    const parts = this.seen
    // Later ones contain the earlier ones, so a chain is read once, from its end.
    const found = new Map(routers.toReversed().flatMap((c) => (parts.has(c) ? [] : [[c, this.call(f, calls.indexOf(c), new Map(), 0)] as const])))
    return withoutPrefix(distinct([...routers.flatMap((c) => (parts.has(c) ? [] : (found.get(c) ?? []))), ...returned]))
  }

  /** A function that hands on what another one has built, as part of something else. */
  private returned(f: RustFunction, given: Given, depth: number): Route[] {
    return f.data.ret && namesRouter(f.data.ret) ? f.data.returns.flatMap((r) => this.router(f, r, given, depth + 1)) : []
  }

  private router(f: RustFunction, e: Expr | undefined, given: Given, depth: number): Route[] {
    if (!e) return []
    const next = (x: Expr | undefined): Route[] => this.router(f, x, given, depth)
    switch (e.k) {
      case 'local':
        return given.get(e.i)?.routes ?? next(f.data.locals[e.i]?.init)
      case 'try':
      case 'elem':
      case 'part':
      case 'field':
        // let (router, state) = build();
        return next(e.of)
      case 'either':
        return withoutPrefix(distinct(e.of.flatMap(next)))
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
    const { data } = call
    const targets = this.meant(call, given)
    const next = (x: Expr | undefined): Route[] => {
      // Only what is a router in the same function counts as a part of it.
      if (x) this.mark(f, x)
      return this.router(f, x, given, depth)
    }
    if (targets.length) {
      const base = data.on ? next(data.on) : []
      return distinct([...base, ...targets.flatMap((t) => this.inside(t, data.args.map((a) => ({ routes: next(a), type: this.resolver.of(f).typeOf(a) })), depth))])
    }
    if (!data.on) return data.args.flatMap(next)
    const base = next(data.on)
    const [first, second] = data.args
    switch (data.name) {
      case 'routes':
        return [...base, ...this.documented(f, first)]
      case 'route':
      case 'route_service':
      case 'api_route':
      case 'api_route_with':
        return [...base, ...this.handlers(f, second, 0).map((h) => ({ ...h, path: this.path(f, first) }))]
      case 'nest':
      case 'nest_service':
      case 'nest_api_service': {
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

  /** In fn routes<T: Service>(service: T), service.more() is that of the type that the function is given. */
  private meant({ data, targets, doubt }: RustCall, given: Given): RustFunction[] {
    let on = data.on
    while (on?.k === 'try' || on?.k === 'field') on = on.of
    const type = doubt && on?.k === 'local' ? this.program.strip(given.get(on.i)?.type) : undefined
    const own = type?.item && type.item.kind !== 'trait' ? this.program.method(type, data.name) : undefined
    return own ? [own] : targets
  }

  /** routes!(list, create) of utoipa-axum: the addresses are in the attributes of the handlers. */
  private documented(f: RustFunction, e: Expr | undefined): Route[] {
    if (e?.k === 'local') return this.documented(f, f.data.locals[e.i]?.init)
    if (e?.k !== 'call') return []
    const { data } = this.resolver.of(f).call(e.i)
    // routes!(list).layer(...)
    if (data.on) return this.documented(f, data.on)
    if (data.name !== 'routes') return []
    return data.args.flatMap((a) => this.handler(f, a)).flatMap((method) => (method.data.route?.http ?? ['ANY']).map((http) => ({ http, path: method.data.route?.path ?? '/${path}', method })))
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
  private inside(f: RustFunction, args: { routes: Route[]; type: RType | undefined }[], depth: number): Route[] {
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
    const verb = verbOf(data.name)
    if (!VERBS.has(verb)) return data.on ? base : data.args.flatMap(next)
    const verbs = verb === 'on' ? this.filter(f, data.args[0]) : [verb.toUpperCase()]
    const own = this.handler(f, verb === 'on' ? data.args[1] : data.args[0])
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

/** (Router<State>, OpenApi) */
const namesRouter = (t: TypeData): boolean => /\b(?:Api|OpenApi)?Router\b/.test(t.name) || !!t.args?.some(namesRouter)

/** if prefix.is_empty() { router } else { Router::new().nest(prefix, router) }: a prefix that is not known says nothing about an address that there is without it. */
function withoutPrefix(routes: Route[]): Route[] {
  const known = new Set(routes.map((r) => `${r.http} ${r.path} ${r.method.id}`))
  return routes.filter((r) => {
    const rest = /^\/?\$\{[^}]*\}(\/.*|$)/.exec(r.path)?.[1]
    return rest === undefined || !known.has(`${r.http} ${rest || '/'} ${r.method.id}`)
  })
}

const distinct = (routes: Route[]): Route[] => [...new Map(routes.map((r) => [`${r.http} ${r.path} ${r.method.id}`, r])).values()]
