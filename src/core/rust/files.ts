import type { FileRules } from '../source-files'

/** They hold no code of the program. Below a source root the same names are ordinary modules: `src/tests`. */
const OTHER_DIRS = new Set(['target', 'tests', 'benches', 'examples', 'migrations'])
const IN_SOURCES = /(?:^|\/)src\//

export const RUST_FILES: FileRules = {
  sources: /(?:\.rs|\.sql|(?:^|\/)Cargo\.toml)$/,
  code: /\.rs$/,
  editorLanguage: 'rust',
  projectFiles: ['Cargo.toml'],
  isSkipped: (folder) => OTHER_DIRS.has(folder.slice(folder.lastIndexOf('/') + 1)) && !IN_SOURCES.test(folder),
}
