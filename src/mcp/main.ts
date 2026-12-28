#!/usr/bin/env node
// node mcp.cjs <project folder> [--lang en|ko]
import { statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { version } from '../../package.json'
import { Session } from '../core/session'
import { toLocale } from '../shared/messages'
import { serveMcp } from './server'

const { values, positionals } = parseArgs({ allowPositionals: true, options: { lang: { type: 'string' } } })
const root = resolve(positionals[0] ?? '.')
if (!statSync(root, { throwIfNoEntry: false })?.isDirectory()) {
  console.error(`not a folder: ${root}`)
  process.exit(2)
}
const locale = toLocale(values.lang ?? process.env.CODEMAP_LANG ?? Intl.DateTimeFormat().resolvedOptions().locale)
void serveMcp({ session: new Session(root, { wasmDir: __dirname, threads: { script: join(__dirname, 'reader.cjs') } }), locale, version, input: process.stdin, output: process.stdout }).then(() => process.exit(0))
