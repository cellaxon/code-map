// The statements that are run with SQLx.
import { distinctTables, tableUses, type SqlTable } from '../sql-tables'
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

export class Statements {
  private readonly known = new Map<RustCall, Statement>()

  constructor(
    program: Program,
    private readonly resolver: Resolver,
    private readonly texts: Texts,
  ) {
    for (const f of program.functions) {
      for (const call of resolver.calls(f)) {
        const is = this.read(f, call)
        if (is) this.known.set(call, is)
      }
    }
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
    if (FUNCTION.test(external)) return statement(data.name, this.texts.of(f, data.args[0]))
    if (on?.name === 'QueryBuilder' && BUILD.test(data.name)) return statement('QueryBuilder', this.texts.of(f, data.on))
    // connection.execute("...")
    if (data.on && RUN.test(data.name) && on?.name !== 'SqlQuery') {
      const [first] = data.args
      const sql = first && this.resolver.of(f).typeOf(first)?.name === 'String' ? this.texts.of(f, first) : undefined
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

function statement(api: string, sql: string | undefined, file?: string): Statement {
  if (sql === undefined) return { api, tables: [], label: api }
  const tables = distinctTables(tableUses(sql))
  const changed = tables.find((t) => t.op === 'write')
  const verb = VERB.exec(sql.replace(/^(?:\s|--[^\n]*\n|\/\*[\s\S]*?\*\/)+/, ''))?.[1]?.toUpperCase()
  // WITH ... INSERT INTO
  const main = verb === 'WITH' ? (changed ? (/\b(insert|update|delete|merge)\b/i.exec(sql)?.[1]?.toUpperCase() ?? verb) : 'SELECT') : verb
  const [first] = tableUses(outermost(sql))
  const table = changed ?? tables.find((t) => t.name === first?.name) ?? tables[0] ?? first
  const op = changed ? 'write' : verb ? (READS.has(verb) ? 'read' : 'write') : undefined
  return { api, sql, tables, ...(op ? { op } : {}), label: [main ?? 'SQL', table?.name].filter(Boolean).join(' '), ...(file ? { file } : {}) }
}
