import { resolve } from 'node:path'
import { copyGrammar } from '../scripts/bundle-options.mjs'

export default (): Promise<void> => copyGrammar(resolve('tmp/wasm'))
