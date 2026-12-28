// Code that runs without being called: what takes values out of a request, middleware, and the start of a program.
import { isModule, type Program, type RType, type RustFunction, type TypeInfo } from './program'
import type { Resolver } from './resolver'
import type { RustEntry } from './routes'

const MIDDLEWARE = /^from_(?:fn|extractor)(?:_with_state)?$/

/** The function that makes a value of this type out of a request, for a type that can be a parameter of a handler. */
export function extractorOf(t: TypeInfo): RustFunction | undefined {
  for (const i of t.impls) {
    if (/^(?:Optional)?FromRequest(?:Parts)?$/.test(i.trait?.name ?? '')) return i.methods.find((f) => f.name.includes('from_request')) ?? i.methods[0]
  }
  return undefined
}

/** They are entries of their own: most of them are part of nearly every request. */
export function findStarts(program: Program, resolver: Resolver, handlers: RustEntry[]): RustEntry[] {
  const out = new Map<string, RustEntry>()
  const add = (entryType: 'filter' | 'startup', path: string, method: RustFunction): void => {
    const id = `ep:${entryType}:${method.id}`
    out.set(id, { id, http: entryType.toUpperCase(), path, pathLiteral: true, entryType, method, controller: method.owner })
  }
  const extract = (t: RType | undefined, depth = 0): void => {
    if (!t || depth > 6) return
    const f = t.item && extractorOf(t.item)
    if (f) add('filter', f.owner.name, f)
    for (const a of t.args) extract(a, depth + 1)
  }
  const passThrough = new Set(handlers.map((h) => h.method))
  for (const f of program.functions) {
    for (const call of resolver.calls(f)) {
      if (!MIDDLEWARE.test(call.name) || call.targets.length) continue
      for (const t of call.data.types ?? []) extract(program.type(t, program.scopeOf(f)))
      const last = call.data.args.at(-1)
      if (last?.k !== 'call' || !resolver.of(f).call(last.i).data.ref) continue
      for (const m of resolver.of(f).call(last.i).targets) {
        add('filter', `${m.owner.name}.${m.name}`, m)
        passThrough.add(m)
      }
    }
    // The start of a program is in the root of its crate.
    if (f.name === 'main' && isModule(f.owner) && !f.owner.fqn.includes('::')) add('startup', `${f.owner.name}.main`, f)
  }
  // Middleware takes values out of requests as well.
  for (const f of passThrough) for (const p of f.data.params) extract(program.type(p, program.scopeOf(f)))
  return [...out.values()].sort((a, b) => a.http.localeCompare(b.http, 'en') || a.path.localeCompare(b.path, 'en') || (a.id < b.id ? -1 : 1))
}
