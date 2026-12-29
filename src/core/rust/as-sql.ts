// Statements that a library makes without any SQL in the code: written down as far as it says which tables are used.
import { MADE, type SqlTable } from '../sql-tables'

export type Verb = 'select' | 'insert' | 'update' | 'delete' | 'truncate'

export function asSql(verb: Verb, tables: readonly SqlTable[]): string {
  const [changed, read] = [names(tables, 'write'), names(tables, 'read')]
  const select = `SELECT * ${read.length ? `FROM ${read.join(' JOIN ')}` : ''}`.trimEnd()
  if (verb === 'select' && !changed.length) return select + MADE
  const [first = '${table}', ...others] = changed
  if (verb === 'truncate') return `TRUNCATE TABLE ${changed.join(', ')}` + MADE
  const own = verb === 'insert' ? `INSERT INTO ${first} ${read.length ? select : 'VALUES ()'}` : `${verb === 'delete' ? 'DELETE FROM' : 'UPDATE'} ${first} ${verb === 'delete' ? '' : 'SET x = 1 '}WHERE x IN (${select})`
  return [own, ...others.map((t) => `UPDATE ${t} SET x = 1`)].join('; ') + MADE
}

const names = (tables: readonly SqlTable[], op: SqlTable['op']): string[] => [...new Set(tables.flatMap((t) => (t.op === op ? t.name : [])))]

/** "UserSessions" is "user_sessions", as the crate heck has it. */
export const snake = (name: string): string => name.replace(/([a-z\d])([A-Z])|([A-Z])([A-Z][a-z])/g, (_, a = '', b = '', c = '', d = '') => `${a}${c}_${b}${d}`).toLowerCase()
