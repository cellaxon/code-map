import { readCargo } from '../../src/core/rust/cargo'
import { extractRust } from '../../src/core/rust/extract'
import { Program } from '../../src/core/rust/program'
import { Resolver } from '../../src/core/rust/resolver'
import { createRustParser } from '../../src/core/rust/syntax'
import { wasmDir } from './project'

/** The parts of a Rust project, by file. A Cargo.toml for a crate "app" is added if there is none. */
export async function rustProgram(files: Record<string, string>): Promise<{ program: Program; resolver: Resolver }> {
  const all: Record<string, string> = Object.keys(files).some((f) => f.endsWith('Cargo.toml')) ? files : { 'Cargo.toml': '[package]\nname = "app"', ...files }
  const parser = await createRustParser(wasmDir)
  try {
    const of = (end: string): [string, string][] => Object.entries(all).filter(([f]) => f.endsWith(end))
    const program = new Program(
      of('.rs').map(([f, text]) => extractRust(parser, f, text)),
      of('Cargo.toml').flatMap(([f, text]) => readCargo(f, text) ?? []),
      of('.sql').map(([file, sql]) => ({ file, sql })),
    )
    return { program, resolver: new Resolver(program) }
  } finally {
    parser.delete()
  }
}
