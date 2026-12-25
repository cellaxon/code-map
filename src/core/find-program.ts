import { existsSync } from 'node:fs'
import { delimiter, isAbsolute, join } from 'node:path'

/**
 * Full path of an installed program. Only PATH is searched, and of it only full paths: a program of the
 * same name in the current folder, which is that of the project, must not be run.
 */
export function findProgram(name: string, endings: string[] = ['.exe', '.cmd']): string | undefined {
  const names = process.platform === 'win32' ? endings.map((e) => name + e) : [name]
  const folders = (process.env.PATH ?? '').split(delimiter).filter((f) => isAbsolute(f))
  return folders.flatMap((f) => names.map((n) => join(f, n))).find((file) => existsSync(file))
}
