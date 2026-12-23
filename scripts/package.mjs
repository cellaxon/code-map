// npm run package [-- <output folder>] : builds the .vsix and checks its size and contents.
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'

const MAX_BYTES = 2 * 1024 * 1024
const root = resolve(import.meta.dirname, '..')
const { name, version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const folder = resolve(process.argv[2] ?? root)
const vsix = join(folder, `${name}-${version}.vsix`)
const node = (...args) => execFileSync(process.execPath, args, { cwd: root, stdio: 'inherit' })

mkdirSync(folder, { recursive: true })
node('esbuild.mjs')
// What goes in is listed under "files" in package.json. Everything is bundled, so there are no dependencies to collect.
node('node_modules/@vscode/vsce/vsce', 'package', '--no-dependencies', '--out', vsix)
node('scripts/check-clean.mjs', '--vsix', vsix)
const { size } = statSync(vsix)
console.log(`${vsix}: ${(size / 1024).toFixed(0)} KB`)
if (size > MAX_BYTES) throw new Error('the package is larger than 2 MB')
