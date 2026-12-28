// What every language needs of tree-sitter.
import { join } from 'node:path'
import { Language, Parser, type Node } from 'web-tree-sitter'

let runtime: Promise<void> | undefined
const grammars = new Map<string, Promise<Language>>()

/**
 * Loads each grammar once per thread. `wasmDir` holds web-tree-sitter.wasm and the grammars; it is given explicitly
 * because a CommonJS bundle has no import.meta.url to find them with.
 */
export async function createParser(wasmDir: string, grammar: string): Promise<Parser> {
  runtime ??= Parser.init({ locateFile: (name: string) => join(wasmDir, name) })
  await runtime
  let language = grammars.get(grammar)
  if (!language) grammars.set(grammar, (language = Language.load(join(wasmDir, grammar))))
  const parser = new Parser()
  parser.setLanguage(await language)
  return parser
}

/** Named children, comments included. */
export const kids = (n: Node): Node[] => n.namedChildren.filter((c): c is Node => c !== null)
export const isComment = (n: Node): boolean => n.type === 'line_comment' || n.type === 'block_comment'
export const lineOf = (n: Node): number => n.startPosition.row + 1

/** Hands the syntax tree of a source to `read`, which must not keep any of its nodes. */
export function parse<T>(parser: Parser, source: string, read: (root: Node) => T): T {
  const tree = parser.parse(source)
  if (!tree) throw new Error('parser returned no tree')
  try {
    return read(tree.rootNode)
  } finally {
    tree.delete()
  }
}

/** Where the parser first lost track. */
export function firstError(n: Node): number {
  for (const c of n.children) {
    if (!c) continue
    if (c.isError || c.isMissing) return lineOf(c)
    if (c.hasError) return firstError(c)
  }
  return lineOf(n)
}
