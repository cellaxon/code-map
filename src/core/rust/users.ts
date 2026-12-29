// Finds the functions that a change of a type or a constant affects without a call.
import { pacer } from '../pace'
import type { RustCode as Code } from './code'
import type { Expr, FunctionData, TypeData } from './model'
import { relatives } from './sea-orm-types'
import { inside, isConst, isType, type Found, type Program, type RType, type RustFunction, type TypeInfo } from './program'

export interface Wanted {
  item: { near: string[] }
  /** With "!" for a macro. */
  name: string
  isMeant(found: Found | undefined): boolean
  /** Is filled with those that mention it. */
  users: string[]
}

const COMMENTS = /b?r(#*)"[\s\S]*?"\1|"(?:[^"\\]|\\[\s\S])*"|'(?:[^'\\\n]|\\(?:u\{[^}]*\}|x..|.))'|\/\/[^\n]*|\/\*[\s\S]*?\*\//g
const node = (f: RustFunction): string => `m:${f.id}`

export class Users {
  private readonly program: Program
  private holders?: Map<TypeInfo, Set<TypeInfo>>

  constructor(private readonly code: Code) {
    this.program = code.program
  }

  /** A type and all that have it in a field. */
  around(type: TypeInfo): TypeInfo[] {
    if (!this.holders) {
      this.holders = new Map()
      for (const t of this.program.types) {
        const scope = inside({ name: t.name, args: [], item: t })
        const fields = [t.data.fields, ...(t.data.variants?.values() ?? [])].flatMap((f) => [...(f?.values() ?? [])])
        for (const part of fields.flatMap((f) => itemsOf(this.program.type(f, scope)))) this.holders.set(part, (this.holders.get(part) ?? new Set()).add(t))
      }
    }
    const seen = new Set([type])
    for (const t of seen) for (const h of [...relatives(t), ...(this.holders.get(t) ?? [])]) seen.add(h)
    return [...seen]
  }

  /** Functions that name one of the types in their body. The map shows those that name it in front of it. */
  handling(types: TypeInfo[]): string[] {
    const wanted = new Set(types)
    const names = new Set(types.map((t) => t.name))
    // use entity::order::Entity as Order
    for (const m of this.program.modules.values()) for (const [alias, path] of m.data.uses) if (names.has(path.slice(path.lastIndexOf(':') + 1))) names.add(alias)
    return this.program.functions.filter((f) => {
      const { scope } = this.code.resolver.of(f)
      const isNamed = (path: string): boolean => path === 'Self' || path.split('::').some((p) => names.has(p))
      const isWanted = (t: TypeData): boolean => (isNamed(t.name) && itemsOf(this.program.type(t, scope)).some((i) => wanted.has(i))) || !!t.args?.some(isWanted)
      const isPath = (path: string): boolean => {
        if (!isNamed(path) && !path.startsWith('Self::')) return false
        const found = this.program.value(path, scope) ?? this.program.find(path, scope.module, 'type')
        // Order::find(), which a derive has added.
        const at = path.lastIndexOf('::')
        const of = at > 0 && (!found || 'external' in found) ? this.program.find(path.slice(0, at), scope.module, 'type') : found
        return isType(of) ? wanted.has(of) : !!of && 'variant' in of && wanted.has(of.of)
      }
      return (
        f.data.locals.slice(f.data.params.length).some((l) => l.type && isWanted(l.type)) ||
        f.data.calls.some((c) => c.types?.some(isWanted) || (c.path !== undefined && isPath(c.path))) ||
        [...expressions(f)].some((e) => (e.k === 'type' ? isWanted(e.type) : e.k === 'path' ? isPath(e.path) : e.k === 'part' && isPath(e.name)))
      )
    }).map(node)
  }

  /** Functions that use a field of a type. */
  reading(type: TypeInfo, name: string): string[] {
    return this.program.functions.filter((f) => {
      const reader = this.code.resolver.of(f)
      return [...expressions(f)].some((e) => e.k === 'field' && e.name === name && this.program.strip(reader.typeOf(e.of))?.item === type)
    }).map(node)
  }

  /** Handlers with a parameter that is taken out of the request as this type. */
  taking(type: TypeInfo): string[] {
    return this.code.entryPoints.filter(({ method: m }) => m.data.params.some((p) => itemsOf(this.program.type(p, this.program.scopeOf(m))).includes(type))).map((e) => node(e.method))
  }

  /** Looks through the source: a constant may stand in places that say nothing about calls. */
  async mentioning(wanted: Wanted[], read: (file: string) => Promise<string | undefined>): Promise<void> {
    if (!wanted.length) return
    const { program } = this
    // A constant that is made from one of them changes with it.
    const constants = [...program.modules.values()].flatMap((m) => m.data.items.flatMap((c) => (c.kind === 'const' ? { c, m } : [])))
    const all = wanted.map((w) => ({ w, name: w.name, isMeant: (x: Found | undefined) => w.isMeant(x) }))
    for (const { w, isMeant } of all) {
      for (const { c, m } of constants) {
        const parts = [...(c.value ? within(c.value) : []), ...(c.made ? expressionsOf(c.made) : [])]
        if (!parts.length || all.some((x) => x.w === w && x.name === c.name)) continue
        if (parts.some((e) => e.k === 'path' && isMeant(program.find(e.path, m, 'value')))) all.push({ w, name: c.name, isMeant: (x) => isConst(x) && x.const === c })
      }
    }
    const pause = pacer()
    const functions = Map.groupBy(program.functions, (f) => f.file)
    for (const [file, own] of functions) {
      const text = await read(file)
      const here = text ? all.filter((x) => text.includes(x.name)) : []
      if (!text || !here.length) continue
      const source = text.replace(COMMENTS, (m) => (/^\/[/*]/.test(m) ? m.replace(/[^\n]/g, ' ') : m))
      const starts = [0]
      for (let i = source.indexOf('\n'); i >= 0; i = source.indexOf('\n', i + 1)) starts.push(i + 1)
      for (const { w, name, isMeant } of here) {
        for (const m of source.matchAll(new RegExp(String.raw`(?<![\w.])(?:\w+\s*::\s*)*${name}${name.endsWith('!') ? '' : String.raw`\b`}`, 'g'))) {
          const line = starts.findLastIndex((s) => s <= m.index + m[0].length - 1) + 1
          const f = innermost(own, line)
          if (!f) continue
          const { scope } = this.code.resolver.of(f)
          const path = m[0].replace(/\s+/g, '')
          if (isMeant(program.value(path, scope)) || isMeant(program.find(path, scope.module, 'type'))) w.users.push(node(f))
        }
      }
      await pause()
    }
  }
}

function innermost(functions: RustFunction[], line: number): RustFunction | undefined {
  return functions.filter((f) => line >= f.start && line <= f.endLine).reduce<RustFunction | undefined>((a, b) => (a && a.endLine - a.start <= b.endLine - b.start ? a : b), undefined)
}

/** The types of the project that are part of a type. */
const itemsOf = (t: RType | undefined, depth = 0): TypeInfo[] => (!t || depth > 8 ? [] : [...(t.item ? [t.item] : []), ...t.args.flatMap((a) => itemsOf(a, depth + 1))])

/** All expressions of a function, with those in others. */
const expressions = ({ data }: RustFunction): Generator<Expr> => expressionsOf(data)

function* expressionsOf(data: FunctionData): Generator<Expr> {
  for (const l of data.locals) for (const e of [l.init, ...(l.more ?? [])]) if (e) yield* within(e)
  for (const c of data.calls) for (const e of [c.on, ...c.args]) if (e) yield* within(e)
  for (const e of data.returns) yield* within(e)
}

function* within(e: Expr): Generator<Expr> {
  yield e
  if (e.k === 'closure') yield* within(e.value)
  else if ('of' in e && e.of) for (const x of Array.isArray(e.of) ? e.of : [e.of]) yield* within(x)
  if (e.k === 'list') for (const x of e.more ?? []) yield* within(x)
}
