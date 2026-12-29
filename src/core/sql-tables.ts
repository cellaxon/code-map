// Finds the tables a SQL statement reads and writes. This is not a SQL parser: it looks for the places
// where the dialects allow a table, which also works on statements put together from optional parts.

export interface SqlTable {
  /** As written, without quotes. What is only known while the program runs stays as "${name}". */
  name: string
  op: 'read' | 'write'
  /** Changed together with the table of an entity, through a relation. */
  along?: true
  /** Where the relation is, for a table that has no class. */
  at?: { file: string; line: number }
}

/** Marks the end of one alternative and the start of the next: only one of the two is used. */
export const ALTERNATIVE = '\u0001'
/** In a text that stands for calls of a library: it names the tables, and is no SQL that anyone has written. */
export const MADE = '\u0003'
/** In a text of the code, where "${name}" is a variable that is not known: what Spring fills in from the configuration. */
export const CONFIGURED = '\uE000{'

const PART = String.raw`(?:(?:\$\{[^}]*\}|[\p{L}\p{N}_$#@])+|"[^"]+"|${'`[^`]+`'}|\[[^\]]+\])`
const TOKEN = new RegExp(String.raw`${PART}(?:\s*\.\s*${PART})*|[(),;${ALTERNATIVE}]`, 'gu')
const IGNORED = new RegExp(String.raw`--[^\n]*|/\*[\s\S]*?\*/|'(?:[^']|'')*'`, 'g')

/** Words that end a list of tables. */
const ENDS = new Set(
  'where group order having limit offset fetch union minus except intersect set values select for connect start window returning when qualify option output'.split(' '),
)
/** Words that can follow a table but are not its alias. */
const NOT_AN_ALIAS = new Set([...ENDS, ...'on using join inner left right full cross natural straight_join outer apply from into with as use force ignore partition tablesample pivot unpivot default and or then'.split(' ')])
/** Words that may stand between the keyword and the table. */
const SKIPPED = new Set(['only', 'lateral', 'ignore', 'low_priority', 'high_priority', 'delayed', 'quick', 'overwrite', 'table', 'fetch'])
const NOT_A_TABLE = new Set(['dual', 'sysibm.sysdummy1', 'values', 'unnest'])
/** Before "update" these mean something else: FOR UPDATE, ON DUPLICATE KEY UPDATE. */
const BEFORE_OTHER_UPDATE = new Set(['for', 'key', 'on', 'do'])

interface Level {
  /** A table comes next, and what happens to it. */
  expect?: 'read' | 'write' | undefined
  /** Inside a list of tables, where a comma brings another one. */
  list: boolean
  /** Whether this level holds a query: FROM also occurs in functions, as in EXTRACT(YEAR FROM x). */
  query: boolean
  verb: string
}
export interface NamedTable extends SqlTable {
  alias: string | undefined
}

/** Whether a name is only partly known. A schema may be: the table is what counts. */
export const isDynamic = (name: string): boolean => name.slice(name.lastIndexOf('.') + 1).includes('${')

const clean = (token: string): string =>
  token
    .replace(/\s*\.\s*/g, '.')
    .replace(/["`[\]]/g, '')
    .replace(/^(?:\$\{[^}]*\}\.)+(?=.)/, '')

/** Each place where one or more statements name a table, in order. */
export function tableUses(sql: string): NamedTable[] {
  const tokens = (sql.replace(IGNORED, ' ').match(TOKEN) ?? []) as string[]
  return split(tokens).flatMap(statementTables)
}

/** Each table once: one that is read and written counts as written. */
export function distinctTables(tables: SqlTable[]): SqlTable[] {
  const out = new Map<string, SqlTable>()
  for (const { name, op } of tables) {
    const key = name.toLowerCase()
    if (op === 'write' || !out.has(key)) out.set(key, { name: out.get(key)?.name ?? name, op })
  }
  return [...out.values()]
}

function split(tokens: string[]): string[][] {
  const out: string[][] = [[]]
  for (const t of tokens) {
    if (t === ';') out.push([])
    else out.at(-1)?.push(t)
  }
  return out
}

/** Names given to subqueries by WITH; they look like tables where they are used. */
function namedQueries(words: string[]): Set<string> {
  const out = new Set<string>()
  if (!words.includes('with')) return out
  words.forEach((w, i) => {
    if (w !== 'as' || !(words[i + 1] === '(' || (words[i + 1] ?? '').endsWith('materialized'))) return
    let at = i - 1
    if (words[at] === ')') while (at > 0 && words[at] !== '(') at--
    out.add(words[words[at] === '(' ? at - 1 : at] ?? '')
  })
  return out
}

function statementTables(tokens: string[]): NamedTable[] {
  const words = tokens.map((t) => t.toLowerCase())
  const named = namedQueries(words)
  /** ORDER and GROUP are tables, or entities, where BY does not follow. */
  const ends = (i: number): boolean => ENDS.has(words[i] ?? '') && !(words[i] === 'fetch' && words[i - 1] === 'join') && !((words[i] === 'order' || words[i] === 'group') && words[i + 1] !== 'by')
  const found: NamedTable[] = []
  /** What DELETE and UPDATE name before the list of tables may be an alias from that list. */
  const targets: string[] = []
  const levels: Level[] = [{ list: false, query: true, verb: '' }]
  for (let i = 0; i < tokens.length; i++) {
    const level = levels.at(-1) as Level
    const word = words[i] ?? ''
    const next = words[i + 1] ?? ''
    const before = words[i - 1] ?? ''
    if (word === '(') {
      // FROM (a JOIN b ...) or FROM (SELECT ...): the inside decides.
      levels.push({ expect: level.expect === 'read' ? 'read' : undefined, list: !!level.expect, query: !!level.expect, verb: '' })
      level.expect = undefined
    } else if (word === ')') {
      if (levels.length > 1) levels.pop()
    } else if (word === ',') {
      if (level.list) level.expect = 'read'
    } else if (word === ALTERNATIVE) {
      continue
    } else if (word === 'from') {
      if (!level.query || before === 'distinct') continue
      level.list = true
      level.expect = level.verb === 'delete' && !targets.length ? 'write' : 'read'
      level.verb = level.verb === 'delete' ? '' : level.verb
    } else if (word === 'join' || word === 'straight_join' || word === 'apply') {
      level.list = true
      level.expect = 'read'
    } else if (word === 'using') {
      level.list = next !== '('
      // JOIN ... USING (column), but MERGE ... USING (SELECT ...)
      if (next !== '(' || words[i + 2] === 'select' || words[i + 2] === 'with') level.expect = 'read'
    } else if (word === 'into') {
      if (['insert', 'merge', 'replace'].includes(level.verb)) level.expect = 'write'
    } else if ((word === 'insert' || word === 'merge' || word === 'replace') && next !== '(') {
      level.verb = word
    } else if (word === 'delete' && before !== 'on' && before !== 'then') {
      level.verb = 'delete'
      level.query = true
      // DELETE a, b FROM ...; without FROM the table itself follows.
      if (next !== 'from') {
        let at = i + 1
        for (; at < tokens.length && !ends(at) && words[at] !== 'from'; at++) if (words[at] !== ',') targets.push(tokens[at] ?? '')
        if (words[at] !== 'from') targets.splice(1) // DELETE orders o WHERE ...
        i = at - 1
      }
    } else if (word === 'update' && !BEFORE_OTHER_UPDATE.has(before) && before !== 'then') {
      level.expect = 'write'
      level.list = true
      level.verb = 'update'
    } else if (word === 'truncate') {
      level.expect = 'write'
    } else if (word === 'select' || word === 'with') {
      level.query = true
      level.list = level.list && word === 'with'
      level.expect = undefined
    } else if (level.expect && SKIPPED.has(word) && next && !ends(i + 1)) {
      continue
    } else if (ends(i)) {
      level.list = false
      level.expect = undefined
    } else if (level.expect) {
      const op = level.expect
      level.expect = undefined
      const name = clean(tokens[i] ?? '')
      // A function that returns rows, unless this is INSERT INTO orders (id, ...).
      if (op === 'read' && next === '(' && before !== 'into') continue
      if (/^\d/.test(name) && !/[^\d.]/.test(name)) continue
      if (next === ALTERNATIVE) level.expect = op
      if (named.has(name.toLowerCase()) || NOT_A_TABLE.has(name.toLowerCase())) continue
      const at = next === 'as' ? i + 2 : i + 1
      const alias = /^[\p{L}_]/u.test(words[at] ?? '') && !NOT_AN_ALIAS.has(words[at] ?? '') ? words[at] : undefined
      found.push({ name, op, alias })
      // UPDATE o SET ... FROM orders o
      if (op === 'write' && level.verb === 'update' && !alias) targets.push(name)
    }
  }
  return resolveTargets(found, targets)
}

function resolveTargets(found: NamedTable[], targets: string[]): NamedTable[] {
  const out = found.map(({ name, op, alias }) => ({ name, op, alias }))
  for (const target of targets) {
    const name = clean(target)
    const wanted = name.toLowerCase()
    const meant = out.find((f) => f.alias === wanted && f.name.toLowerCase() !== wanted) ?? out.find((f) => f.name.toLowerCase() === wanted)
    if (!meant) out.push({ name, op: 'write', alias: undefined })
    else {
      meant.op = 'write'
      if (meant.name.toLowerCase() !== wanted) for (let i = out.length - 1; i >= 0; i--) if (out[i]?.name.toLowerCase() === wanted) out.splice(i, 1)
    }
  }
  return out
}

export const lastPart = (key: string): string => key.slice(key.lastIndexOf('.') + 1)

/**
 * One key for all spellings of a table. A name without a schema and the same name with one are taken as the
 * same table, unless the project has it in several schemas.
 */
export function tableKeys(names: Iterable<string>): (name: string) => string {
  const schemas = new Map<string, Set<string>>()
  for (const name of names) {
    const key = name.toLowerCase()
    const last = lastPart(key)
    if (last === key) continue
    const known = schemas.get(last)
    if (known) known.add(key)
    else schemas.set(last, new Set([key]))
  }
  return (name) => {
    const key = name.toLowerCase()
    const last = lastPart(key)
    return (schemas.get(last)?.size ?? 0) > 1 ? key : last
  }
}
