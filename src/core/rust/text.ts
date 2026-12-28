import { ALTERNATIVE } from '../sql-tables'
import type { Expr } from './model'
import { isConst, isModule, type Program, type RustFunction } from './program'
import type { FunctionReader, Resolver } from './resolver'

/** Their result is the text they are called on, as far as that matters here. */
const SAME = /^(?:to_string|to_owned|as_str|as_ref|into|clone|trim\w*|into_boxed_str|borrow|replace|replacen|unwrap|expect|to_lowercase|to_uppercase|into_owned|as_bytes|sql|into_sql|unwrap_or\w*|push\w*|separated|persistent)$/
/** They make a text out of their argument. */
const MAKES = /^(?:from|new|to_string|from_str|with_arguments|Borrowed|Owned|Some|Ok|AssertSqlSafe|SqlSafeStr)$/
const MAX_TEXT = 50_000
const MAX_DEPTH = 12

/** Puts text together from what the code says. What is only known while the program runs stays as "${name}". */
export class Texts {
  constructor(
    private readonly program: Program,
    private readonly resolver: Resolver,
  ) {}

  /** Nothing if no part of it is known. */
  of(f: RustFunction, e: Expr | undefined): string | undefined {
    const text = this.read(this.resolver.of(f), e, 0)
    return text?.replace(/\$\{[^}]*\}/g, '').replaceAll(ALTERNATIVE, '').trim() ? text : undefined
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

  private read(at: FunctionReader, e: Expr | undefined, depth: number): string | undefined {
    if (!e || depth > MAX_DEPTH) return undefined
    const next = (x: Expr | undefined): string | undefined => this.read(at, x, depth + 1)
    switch (e.k) {
      case 'text':
        return e.text
      case 'file': {
        return this.sqlOf(this.file(at.f, e.path, true))
      }
      case 'try':
      case 'elem':
      case 'list':
        return next(e.of)
      case 'join': {
        const text = e.of.map((x) => next(x) ?? `\${${nameOf(at, x)}}`).join('')
        return text.slice(0, MAX_TEXT)
      }
      case 'either': {
        const all = [...new Set(e.of.flatMap((x) => next(x) ?? []))]
        return all.length ? all.join(ALTERNATIVE) : undefined
      }
      case 'path': {
        const found = this.program.value(e.path, at.scope)
        if (!isConst(found)) return undefined
        return this.constant(found.const.value, found, depth)
      }
      case 'local': {
        const l = at.f.data.locals[e.i]
        const start = l?.init && next(l.init)
        if (!l?.more) return start
        const more = l.more.map((x) => next(x) ?? `\${${nameOf(at, x)}}`)
        return [start ?? '', ...more].join('').slice(0, MAX_TEXT)
      }
      case 'call':
        return this.call(at, e.i, depth)
      default:
        return undefined
    }
  }

  private constant(value: Expr | undefined, { module, on }: { module: RustFunction['module']; on?: RustFunction['on'] }, depth: number): string | undefined {
    if (!value) return undefined
    // A constant is read like a function that has nothing but its value.
    const f: RustFunction = { id: '', name: '', owner: module, module, file: module.file, line: 0, start: 0, endLine: 0, hasBody: true, ...(on ? { on } : {}), data: { name: '', line: 0, start: 0, endLine: 0, hasBody: true, params: [], locals: [], calls: [], returns: [value] } }
    return this.read(this.resolver.of(f), value, depth + 1)
  }

  private call(at: FunctionReader, i: number, depth: number): string | undefined {
    const { data, targets } = at.call(i)
    const next = (x: Expr | undefined): string | undefined => this.read(at, x, depth + 1)
    const [f] = targets
    if (f && targets.length === 1 && f.hasBody) {
      const all = [...new Set(f.data.returns.flatMap((r) => this.read(this.resolver.of(f), r, depth + 1) ?? []))]
      return all.length && (isModule(f.owner) || all.length < 9) ? all.join(ALTERNATIVE) : undefined
    }
    if (data.on) {
      // ["a", "b"].join(" and ")
      if (data.name === 'join' || data.name === 'concat') return next(data.on)
      if (data.name === 'then' || data.name === 'then_some' || data.name === 'map' || data.name === 'map_or') return this.either(at, data.args, depth)
      return SAME.test(data.name) ? next(data.on) : undefined
    }
    if (/^(?:new|with_capacity|default)$/.test(data.name) && !data.args.some((a) => next(a) !== undefined)) return /(?:String|QueryBuilder)::\w+$/.test(data.path ?? '') ? '' : undefined
    return MAKES.test(data.name) ? next(data.args[0]) : undefined
  }

  private either(at: FunctionReader, args: Expr[], depth: number): string | undefined {
    const all = args.flatMap((a) => this.read(at, a.k === 'closure' ? a.value : a, depth + 1) ?? [])
    return all.length ? all.join(ALTERNATIVE) : undefined
  }
}

/** What to call a part that is not known. */
function nameOf(at: FunctionReader, e: Expr): string {
  if (e.k === 'local') return at.f.data.locals[e.i]?.name || 'value'
  if (e.k === 'path') return e.path
  if (e.k === 'field') return e.name
  if (e.k === 'call') return at.f.data.calls[e.i]?.name ?? 'value'
  return e.k === 'try' || e.k === 'elem' ? nameOf(at, e.of) : 'value'
}
