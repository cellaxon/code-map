import { ALTERNATIVE } from '../sql-tables'
import { BUILT } from './library'
import type { Expr, FunctionData } from './model'
import type { Place, Places } from './place'
import { isConst, isModule, type ConstInfo, type Program, type RType, type RustFunction, type Scope } from './program'
import type { Resolver } from './resolver'
import { composeSql } from './sql-builder'

/** Their result is the text they are called on, as far as that matters here. */
const SAME = /^(?:to_string|to_owned|as_str|as_ref|into|clone|trim\w*|iter|into_iter|chain|copied|cloned|collect\w*|into_boxed_str|borrow|replace|replacen|unwrap|expect|to_lowercase|to_uppercase|into_owned|as_bytes|sql|into_sql(?:_str)?|unwrap_or\w*|map_err|context|with_context|binds?|push\w*|separated|persistent)$/
/** They make a text out of their argument. */
const MAKES = /^(?:from|new|to_string|from_str|with_arguments|quote|Borrowed|Owned|Some|Ok|AssertSqlSafe|SqlSafeStr)$/
/** They hand each of a list to a closure. */
const EACH = /^(?:map|for_each|flat_map|filter_map)$/
const MAX_TEXT = 50_000
const MAX_DEPTH = 12

const scopeIn = ({ in: { scope, f }, on }: Place): Scope => {
  if (!on) return scope
  // impl<T: Route> Linked for T
  const name = f.impl?.data.type.name ?? ''
  return { ...scope, on, ...(scope.params?.has(name) ? { params: new Map([...scope.params, [name, on]]) } : {}) }
}

/** Puts text together from what the code says. What is only known while the program runs stays as "${name}". */
export class Texts {
  private readonly constants = new Map<ConstInfo, RustFunction>()

  constructor(
    private readonly program: Program,
    private readonly resolver: Resolver,
    private readonly places: Places,
  ) {}

  /** Nothing if no part of it is known. */
  of(f: RustFunction, e: Expr | undefined): string | undefined {
    const text = this.read(this.places.of(f), e, 0)
    return text?.replace(/\$\{[^}]*\}/g, '').replaceAll(ALTERNATIVE, '').trim() ? text : undefined
  }

  /** The number of the parameter that this is, unless it is made into something else first. */
  parameter(f: RustFunction, e: Expr | undefined): number | undefined {
    if (e?.k === 'local') {
      const l = f.data.locals[e.i]
      // let sql = sql.trim();
      return l?.more ? undefined : e.i < f.data.params.length ? e.i : this.parameter(f, l?.init)
    }
    if (e?.k === 'try') return this.parameter(f, e.of)
    const call = e?.k === 'call' ? f.data.calls[e.i] : undefined
    if (!call) return undefined
    return call.on ? (SAME.test(call.name) && (!call.args.length || call.name === 'map_err') ? this.parameter(f, call.on) : undefined) : MAKES.test(call.name) ? this.parameter(f, call.args[0]) : undefined
  }

  /** A file with SQL, by a path relative to the crate or to the source file. */
  file(f: RustFunction, path: string, besideSource: boolean): string | undefined {
    const from = besideSource ? f.file.slice(0, Math.max(0, f.file.lastIndexOf('/'))) : this.program.crateFolder(f.module)
    const parts: string[] = []
    for (const p of `${from}/${path}`.split(/[/\\]/)) {
      if (p === '..') parts.pop()
      else if (p && p !== '.') parts.push(p)
    }
    const file = parts.join('/')
    return this.program.sqlFiles.has(file) ? file : undefined
  }

  sqlOf(file: string | undefined): string | undefined {
    return file && this.program.sqlFiles.get(file)?.sql
  }

  private read(at: Place, e: Expr | undefined, depth: number, before?: number): string | undefined {
    if (!e || depth > MAX_DEPTH) return undefined
    if ((e.k === 'local' || e.k === 'call') && isBuilder(at.in.typeOf(e))) return this.built(at, e, depth, before)
    const next = (x: Expr | undefined): string | undefined => this.read(at, x, depth + 1)
    switch (e.k) {
      case 'text':
        return e.text
      case 'file': {
        return this.sqlOf(this.file(at.in.f, e.path, true))
      }
      case 'try':
      case 'elem':
        return next(e.of)
      case 'part':
        return /^(?:Some|Ok)$/.test(e.name) ? next(e.of) : undefined
      case 'list': {
        const all = [...(e.of ? [e.of] : []), ...(e.more ?? [])].flatMap((x) => next(x) ?? [])
        return all.length ? all.join(ALTERNATIVE) : undefined
      }
      case 'field':
        // let (sql, name) = if all { ("select ...", "a") } else { ... };
        return this.any(tuples(at, e.of).map((x) => next(x.of[Number(e.name)])))
      case 'closure':
        return next(e.value)
      case 'given': {
        // tables.iter().map(|t| format!("select * from {t}"))
        const on = e.at ? undefined : at.in.f.data.calls[e.call]
        return on && EACH.test(on.name) ? next(on.on) : undefined
      }
      case 'join': {
        return joined(e.of.map((x) => ({ text: next(x) ?? `\${${nameOf(at, x)}}`, local: x.k === 'local' ? x.i : undefined }))).slice(0, MAX_TEXT)
      }
      case 'either':
        return this.any(e.of.map(next))
      case 'path': {
        const scope = scopeIn(at)
        const found = this.program.value(e.path, scope)
        // const TABLE: &str; in a trait
        const all = isConst(found) && (found.const.value ?? found.const.made) ? [found] : this.program.valuesOfImplementers(e.path, scope).filter(isConst)
        return this.any(all.map((c) => this.constant(c, depth)))
      }
      case 'local': {
        const l = at.in.f.data.locals[e.i]
        const from = at.given?.get(e.i)
        const start = from ? this.read(from.at, from.e, depth + 1) : l?.init && next(l.init)
        if (!l?.more) return start
        const isList = l.init?.k === 'list' || at.in.typeOf(e)?.name === 'Vec'
        const more = l.more.map((x) => next(x) ?? `\${${nameOf(at, x)}}`)
        return (isList ? [...(start === undefined ? [] : [start]), ...more].join(ALTERNATIVE) : [start ?? '', ...more].join('')).slice(0, MAX_TEXT)
      }
      case 'call':
        return this.call(at, e.i, depth)
      default:
        return undefined
    }
  }

  /** One of several. */
  private any(texts: (string | undefined)[]): string | undefined {
    const all = [...new Set(texts.filter((t) => t !== undefined))]
    return all.length ? all.join(ALTERNATIVE) : undefined
  }

  private constant(c: ConstInfo, depth: number): string | undefined {
    const { const: item, module, on } = c
    let f = this.constants.get(c)
    if (!f) {
      // A constant is read like a function that has nothing but its value.
      const data: FunctionData = item.made ?? { name: '', line: 0, start: 0, endLine: 0, hasBody: true, params: [], locals: [], calls: [], returns: item.value ? [item.value] : [] }
      f = { id: '', name: '', owner: module, module, file: module.file, line: 0, start: 0, endLine: 0, hasBody: true, ...(on ? { on } : {}), data }
      this.constants.set(c, f)
    }
    return this.read(this.places.of(f), f.data.returns[0], depth + 1)
  }

  private call(at: Place, i: number, depth: number): string | undefined {
    const call = at.in.call(i)
    const { data, targets } = call
    const next = (x: Expr | undefined): string | undefined => this.read(at, x, depth + 1)
    const [f] = targets
    if (f && targets.length === 1 && f.hasBody) {
      const place = this.places.enter(at, i, f)
      const all = [...new Set(f.data.returns.flatMap((r) => this.read(place, r, depth + 1) ?? []))]
      return all.length && (isModule(f.owner) || all.length < 9) ? all.join(ALTERNATIVE) : undefined
    }
    if (data.on) {
      if (isBuilder(call.on)) {
        const sql = BUILT.test(data.name) ? this.read(at, data.on, depth, i) : undefined
        return sql !== undefined && data.name.startsWith('subquery') ? `(${sql})` : sql
      }
      // ["a", "b"].join(" and ")
      if (data.name === 'join' || data.name === 'concat') return next(data.on)?.replaceAll(ALTERNATIVE, data.args[0] ? (next(data.args[0]) ?? ' ') : '')
      if (data.name === 'then' || data.name === 'then_some' || data.name === 'map' || data.name === 'map_or') return this.either(at, data.args, depth)
      return SAME.test(data.name) ? this.read(at, data.on, depth) : undefined
    }
    if (/^(?:new|with_capacity|default)$/.test(data.name) && !data.args.some((a) => next(a) !== undefined)) return /(?:String|QueryBuilder)::\w+$/.test(data.path ?? '') ? '' : undefined
    return MAKES.test(data.name) ? next(data.args[0]) : undefined
  }

  /** SqlBuilder::select_from("orders").and_where("id = ?").sql() */
  private built(at: Place, e: Expr, depth: number, before?: number): string | undefined {
    const calls = this.places.steps(at, e, before).map((s) => ({ name: s.call.name, args: s.call.data.args.map((a) => this.read(s.at, a, depth + 1) ?? `\${${nameOf(s.at, a)}}`) }))
    return composeSql(calls)?.slice(0, MAX_TEXT)
  }

  private either(at: Place, args: Expr[], depth: number): string | undefined {
    const all = args.flatMap((a) => this.read(at, a.k === 'closure' ? a.value : a, depth + 1) ?? [])
    return all.length ? all.join(ALTERNATIVE) : undefined
  }
}

const isBuilder = (t: RType | undefined): boolean => t?.name === 'SqlBuilder' && !t.item

/** With one part that may be one of several, all of the text is one of several: "from a", "from b" instead of "from a or b". */
function joined(parts: { text: string; local: number | undefined }[]): string {
  const several = parts.filter((p) => p.text.includes(ALTERNATIVE))
  const [first] = several
  const whole = (as: (p: (typeof parts)[number]) => string): string => parts.map(as).join('')
  if (!first || several.some((p) => p !== first && (p.local === undefined || p.local !== first.local))) return whole((p) => p.text)
  const all = first.text.split(ALTERNATIVE).map((one) => whole((p) => (several.includes(p) ? one : p.text)))
  return all.length * (all[0]?.length ?? 0) < MAX_TEXT ? all.join(ALTERNATIVE) : whole((p) => p.text)
}

/** What a value may be that is taken apart: also one of a list. */
function tuples(at: Place, e: Expr | undefined, depth = 0): Extract<Expr, { k: 'tuple' }>[] {
  if (!e || depth > 6) return []
  if (e.k === 'tuple') return [e]
  const from = e.k === 'local' ? [at.in.f.data.locals[e.i]?.init] : e.k === 'either' ? e.of : e.k === 'elem' ? [e.of] : e.k === 'list' ? [e.of, ...(e.more ?? [])] : []
  return from.flatMap((x) => tuples(at, x, depth + 1))
}

/** What to call a part that is not known. */
function nameOf(at: Place, e: Expr): string {
  if (e.k === 'local') return at.in.f.data.locals[e.i]?.name || 'value'
  if (e.k === 'path') return e.path
  if (e.k === 'field') return e.name
  if (e.k === 'call') return at.in.f.data.calls[e.i]?.name ?? 'value'
  return e.k === 'try' || e.k === 'elem' ? nameOf(at, e.of) : 'value'
}
