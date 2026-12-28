import type { Code } from './code'
import type { FileRules } from './source-files'

/** What a file contributes to the map. Later steps must not change it: it is kept for as long as the file does not change. */
export interface FileData<Data> {
  data: Data
  /** Where the parser first lost track. The rest is used all the same. */
  syntaxErrorLine?: number
}

/** Holds a parser, which has to be freed. */
export interface Reader<Data> {
  /** Null for a file that has nothing to do with the map after all. */
  read(file: string, text: string): FileData<Data> | null
  close(): void
}

/** The analyser of one language and of the frameworks that are used with it. */
export interface Language<Data = unknown> {
  readonly files: FileRules
  /** `wasmDir` holds web-tree-sitter.wasm and the grammars. */
  open(wasmDir: string): Promise<Reader<Data>>
  /** Works out from all files together what the names in them mean. */
  link(files: Data[]): Code
}
