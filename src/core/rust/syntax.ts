import type { Parser } from 'web-tree-sitter'
import { createParser } from '../syntax'

export const createRustParser = (wasmDir: string): Promise<Parser> => createParser(wasmDir, 'tree-sitter-rust.wasm')
