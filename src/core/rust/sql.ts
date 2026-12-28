// The statements that are run with SQLx.
import { ALTERNATIVE, distinctTables, tableUses, type SqlTable } from '../sql-tables'
import type { Expr } from './model'
import type { Program, RustFunction } from './program'
import type { Resolver, RustCall } from './resolver'
import type { Texts } from './text'

export interface Statement {
  /** What runs it, as it is called in the code. */
  api: string
  /** Nothing if it could not be read. */
  sql?: string
  tables: SqlTable[]
  op?: 'read' | 'write'
  /** What it does and to which table: "SELECT orders". */
  label: string
  /** It is in a file of its own. */
  file?: string
}

const MACRO = /^(?:sqlx::)?query(?:_file)?(?:_as|_scalar)?(?:_unchecked)?$/
const FUNCTION = /^sqlx::(?:\w+::)*(?:query(?:_as|_scalar)?(?:_with)?|raw_sql)$/
const BUILD = /^build(?:_query_as|_query_scalar)?$/
const RUN = /^(?:execute|execute_many|fetch|fetch_one|fetch_optional|fetch_all|fetch_many)$/
const VERB = /^[\s(]*(select|insert|update|delete|with|merge|truncate|create|alter|drop|copy|call|do|set|lock|refresh|replace|begin|commit|pragma|explain|analyze|vacuum|notify|listen|grant)\b/i
const READS = new Set(['SELECT', 'WITH', 'PRAGMA', 'EXPLAIN', 'LISTEN', 'SET', 'BEGIN', 'COMMIT', 'LOCK'])

interface Runner {
  /** The number of the parameter with the statement. */
  parameter: number
  call: RustCall
  /** It is a statement whatever it says. */
  isCertain: boolean
}

export class Statements {
  private readonly known = new Map<RustCall, Statement>()
  /** Functions that run a statement that they are given. */
  private readonly runners = new Map<RustFunction, Runner>()

  constructor(
    program: Program,
    private readonly resolver: Resolver,
    private readonly texts: Texts,
  ) {
    const functions = program.functions.map((f) => ({ f, calls: resolver.calls(f) }))
    for (const { f, calls } of functions) {
      for (const call of calls) {
        const is = this.read(f, call)
        if (is) this.known.set(call, is)
      }
    }
    // Those that call such a function may themselves be given the statement.
    for (let left = 4; this.runners.size && left; left--) {
      const runners = new Map(this.runners)
      this.runners.clear()
      for (const { f, calls } of functions) for (const call of calls) this.handOn(f, call, runners)
    }
  }

  /** What a function is told to run belongs to the one that tells it. */
  private handOn(f: RustFunction, call: RustCall, runners: Map<RustFunction, Runner>): void {
    const [to] = call.targets
    const runner = to && call.targets.length === 1 && !call.data.ref ? runners.get(to) : undefined
    if (!runner) return
    const { args, name } = call.data
    // Type::run(&self, sql)
    const sql = args[runner.parameter + args.length - to!.data.params.length]
    const text = this.texts.of(f, sql)
    if (text === undefined) this.noteIfGiven(f, sql, call, runner.isCertain)
    if (runner.isCertain || (text && VERB.test(text))) this.known.set(call, statement(name, text))
    this.known.delete(runner.call)
  }

  /** fn query(sql: &str) { sqlx::query(sql) } */
  private noteIfGiven(f: RustFunction, e: Expr | undefined, call: RustCall, isCertain: boolean): void {
    const parameter = this.texts.parameter(f, e)
    if (parameter !== undefined) this.runners.set(f, { parameter, call, isCertain })
  }

  /** The statement that a call runs or prepares; every statement is counted once. */
  of(call: RustCall): Statement | undefined {
    return this.known.get(call)
  }

  private read(f: RustFunction, call: RustCall): Statement | null {
    const { data, external = '', on } = call
    if (call.targets.length) return null
    if (data.macro) {
      if (!MACRO.test(external)) return null
      const [first] = data.args
      if (data.name.startsWith('query_file')) {
        const file = first?.k === 'text' ? this.texts.file(f, first.text, false) : undefined
        return statement(`${data.name}!`, this.texts.sqlOf(file), file)
      }
      return statement(`${data.name}!`, this.texts.of(f, first))
    }
    if (data.ref) return null
    if (FUNCTION.test(external)) {
      const text = this.texts.of(f, data.args[0])
      if (text === undefined) this.noteIfGiven(f, data.args[0], call, true)
      return statement(data.name, text)
    }
    if (on?.name === 'QueryBuilder' && BUILD.test(data.name)) return statement('QueryBuilder', this.texts.of(f, data.on))
    // connection.execute("...")
    if (data.on && RUN.test(data.name) && on?.name !== 'SqlQuery') {
      const [first] = data.args
      const isText = first && /^(?:String|str)$/.test(this.resolver.of(f).typeOf(first)?.name ?? '')
      const sql = isText ? this.texts.of(f, first) : undefined
      if (isText && sql === undefined) this.noteIfGiven(f, first, call, false)
      return sql && VERB.test(sql) ? statement(data.name, sql) : null
    }
    return null
  }
}

/** Without what is in brackets: SELECT (SELECT ...), x FROM orders. */
function outermost(sql: string): string {
  let [at, before] = [sql.replace(/'(?:[^']|'')*'/g, ' '), '']
  while (at !== before) [before, at] = [at, at.replace(/\([^()]*\)/g, ' ')]
  return at
}

/** The table differs by the type or the case that it is run for: "orders / items / …". */
function severalTables(sql: string): string | undefined {
  if (!sql.includes(ALTERNATIVE)) return undefined
  const names = [...new Set(sql.split(ALTERNATIVE).flatMap((one) => (VERB.test(one) ? (tableUses(outermost(one))[0]?.name ?? []) : [])))]
  return names.length > 1 ? [...names.slice(0, 2), ...(names.length > 2 ? ['…'] : [])].join(' / ') : undefined
}

function statement(api: string, sql: string | undefined, file?: string): Statement {
  if (sql === undefined) return { api, tables: [], label: api }
  const tables = distinctTables(tableUses(sql))
  const changed = tables.find((t) => t.op === 'write')
  const verb = VERB.exec(sql.replace(/^(?:\s|--[^\n]*\n|\/\*[\s\S]*?\*\/)+/, ''))?.[1]?.toUpperCase()
  // WITH ... INSERT INTO
  const main = verb === 'WITH' ? (changed ? (/\b(insert|update|delete|merge)\b/i.exec(sql)?.[1]?.toUpperCase() ?? verb) : 'SELECT') : verb
  const first = tableUses(outermost(sql))[0]?.name
  const table = changed?.name ?? tables.find((t) => t.name === first)?.name ?? tables[0]?.name ?? first
  const op = changed ? 'write' : verb ? (READS.has(verb) ? 'read' : 'write') : undefined
  return { api, sql, tables, ...(op ? { op } : {}), label: [main ?? 'SQL', severalTables(sql) ?? table].filter(Boolean).join(' '), ...(file ? { file } : {}) }
}
