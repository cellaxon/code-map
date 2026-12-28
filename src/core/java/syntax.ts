import type { Parser } from 'web-tree-sitter'
import { createParser } from '../syntax'

export const createJavaParser = (wasmDir: string): Promise<Parser> => createParser(wasmDir, 'tree-sitter-java.wasm')
