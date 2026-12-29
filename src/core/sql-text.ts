// SQL as the code has it, for people to read.
import { ALTERNATIVE, CONFIGURED, MADE } from './sql-tables'

/** The text for a statement that was put together from strings; nothing if the code holds none, or none that is known. */
export function readableSql(sql: string): string | undefined {
  if (sql.includes(MADE) || !/\w/.test(sql.replace(/\$\{[^}]*\}/g, ''))) return undefined
  return dedent(sql.replaceAll(CONFIGURED, '${').replaceAll(ALTERNATIVE, ' /* or */ '))
}

/** Without the empty lines around it, and without the indentation that all of its lines have. */
export function dedent(text: string): string {
  const lines = text.replace(/\r\n?/g, '\n').split('\n').map((l) => l.trimEnd())
  while (lines.length && !lines[0]) lines.shift()
  while (lines.length && !lines.at(-1)) lines.pop()
  const indents = lines.filter(Boolean).map((l) => /^\s*/.exec(l)?.[0].length ?? 0)
  // The first line may start in the middle of one of the source.
  const least = Math.min(...(indents.length > 1 && !indents[0] ? indents.slice(1) : indents))
  return lines.map((l) => l.slice(Math.min(least, /^\s*/.exec(l)?.[0].length ?? 0))).join('\n')
}
