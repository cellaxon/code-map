import type { FileRules } from '../source-files'

/** They hold no code of the program. Below a source root the same names are ordinary modules: `src/bin`, `src/tests`. */
const OTHER_DIRS = new Set(['target', 'tests', 'benches', 'examples', 'migrations', 'build', 'out', 'dist', 'bin'])
const IN_SOURCES = /(?:^|\/)src\//
/** Sources of other languages for tests: src/test/java. */
const FOREIGN_TESTS = /(?:^|\/)src\/[^/]*test[^/]*\/(?:java|kotlin|groovy|scala|resources)$/i

export const RUST_FILES: FileRules = {
  sources: /(?:\.rs|\.sql|(?:^|\/)Cargo\.toml)$/,
  code: /\.rs$/,
  beside: /\.sql$/,
  editorLanguage: 'rust',
  projectFiles: ['Cargo.toml'],
  isSkipped: (folder) => (OTHER_DIRS.has(folder.slice(folder.lastIndexOf('/') + 1)) && !IN_SOURCES.test(folder)) || FOREIGN_TESTS.test(folder),
}
