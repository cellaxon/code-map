import { JAVA } from './java/language'
import type { Language } from './language'
import { RUST } from './rust/language'

/** With the file rules the only place that knows which languages there are. */
export const LANGUAGES: readonly Language[] = [JAVA, RUST]
