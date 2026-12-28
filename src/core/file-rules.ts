import { JAVA_FILES } from './java/files'
import { RUST_FILES } from './rust/files'
import type { FileRules } from './source-files'

/** Apart from the languages, so that the extension knows which files matter without loading a parser. */
export const FILE_RULES: readonly FileRules[] = [JAVA_FILES, RUST_FILES]
