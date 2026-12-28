import type { Language } from '../language'
import { readCargo } from './cargo'
import { RustCode } from './code'
import { extractRust } from './extract'
import { RUST_FILES } from './files'
import type { CrateData, RustFileData, SqlFileData } from './model'
import { Program } from './program'
import { createRustParser } from './syntax'

export type RustSource = { rust: RustFileData } | { crate: CrateData } | { sql: SqlFileData }

/** Rust with axum and SQLx. */
export const RUST: Language<RustSource> = {
  files: RUST_FILES,

  async open(wasmDir) {
    const parser = await createRustParser(wasmDir)
    return {
      read(file, text) {
        if (file.endsWith('.sql')) return { data: { sql: { file, sql: text } } }
        if (!RUST_FILES.code.test(file)) {
          const crate = readCargo(file, text)
          return crate && { data: { crate } }
        }
        const rust = extractRust(parser, file, text)
        return { data: { rust }, ...(rust.syntaxErrorLine === undefined ? {} : { syntaxErrorLine: rust.syntaxErrorLine }) }
      },
      close: () => parser.delete(),
    }
  },

  link: (files) => new RustCode(linkProgram(files)),
}

export const linkProgram = (files: RustSource[]): Program =>
  new Program(
    files.flatMap((f) => ('rust' in f ? f.rust : [])),
    files.flatMap((f) => ('crate' in f ? f.crate : [])),
    files.flatMap((f) => ('sql' in f ? f.sql : [])),
  )
