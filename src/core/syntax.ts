import { join } from 'node:path'
import { Language, Parser } from 'web-tree-sitter'

let ready: Promise<Language> | undefined

/**
 * Loads the grammar once per thread. `wasmDir` holds web-tree-sitter.wasm and tree-sitter-java.wasm;
 * it is given explicitly because a CommonJS bundle has no import.meta.url to find them with.
 */
export async function createJavaParser(wasmDir: string): Promise<Parser> {
  ready ??= Parser.init({ locateFile: (name: string) => join(wasmDir, name) }).then(() =>
    Language.load(join(wasmDir, 'tree-sitter-java.wasm')),
  )
  const language = await ready
  const parser = new Parser()
  parser.setLanguage(language)
  return parser
}
