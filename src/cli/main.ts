#!/usr/bin/env node
// codemap serve <folder> [--port 4870] [--editor code|idea]   the map in a browser
// codemap mcp <folder>                                        MCP server over stdio
// codemap analyze <folder> [--json]                           summary, or everything as JSON
import { spawn } from 'node:child_process'
import { statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { version } from '../../package.json'
import { openGaps } from '../core/types'
import { Session } from '../core/session'
import { serveMcp } from '../mcp/server'
import { toLocale } from '../shared/messages'
import { CMD, NOT_FROM_HERE } from '../shared/windows'
import { startServer } from './serve'

const USAGE = `codemap serve <folder> [--port 4870] [--editor code|idea]
codemap mcp <folder>
codemap analyze <folder> [--json]
options: --lang en|ko`

function openEditor(editor: string, file: string, line: number): void {
  const args = editor === 'idea' ? ['--line', String(line), file] : ['--goto', `${file}:${line}`]
  // Both launchers are .cmd files on Windows, which need cmd.exe. Names with characters that are
  // special to it are refused rather than escaped.
  const windows = process.platform === 'win32'
  if (windows && /[&|<>^%"!]/.test(file)) throw new Error(`cannot open: ${file}`)
  const child = windows ? spawn(CMD, ['/d', '/c', editor, ...args], { stdio: 'ignore', windowsHide: true, env: { ...process.env, ...NOT_FROM_HERE } }) : spawn(editor, args, { stdio: 'ignore', detached: true })
  child.on('error', (e) => console.error(e.message))
  child.unref()
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { port: { type: 'string', default: '4870' }, editor: { type: 'string', default: 'code' }, json: { type: 'boolean' }, lang: { type: 'string' } },
  })
  const [command, folder = '.'] = positionals
  const root = resolve(folder)
  if (!command || !['serve', 'mcp', 'analyze'].includes(command) || !['code', 'idea'].includes(values.editor)) {
    console.error(USAGE)
    process.exit(2)
  }
  if (!statSync(root, { throwIfNoEntry: false })?.isDirectory()) {
    console.error(`not a folder: ${root}`)
    process.exit(2)
  }
  const locale = toLocale(values.lang ?? process.env.CODEMAP_LANG ?? Intl.DateTimeFormat().resolvedOptions().locale)
  const session = new Session(root, { wasmDir: __dirname, threads: { script: join(__dirname, 'reader.cjs') } })
  if (command === 'mcp') {
    await serveMcp({ session, locale, version, input: process.stdin, output: process.stdout })
    return
  }
  const { summary, graph } = await session.current()
  if (command === 'analyze' && values.json) {
    process.stdout.write(`${JSON.stringify({ ...summary, flows: Object.fromEntries(graph.endpoints.map((e) => [e.id, graph.flow(e.id)])) }, null, 2)}\n`)
    return
  }
  const { stats } = summary
  console.log(`endpoints ${stats.endpoints}, ${Object.entries(stats.counts).map(([what, n]) => `${what} ${n}, `).join('')}gaps ${openGaps(summary.gaps)}`)
  if (command === 'serve') {
    const url = await startServer({ session, locale, port: Number(values.port), assets: join(__dirname, 'webview'), open: (file, line) => openEditor(values.editor, file, line) })
    console.log(url)
  }
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e)
  process.exit(1)
})
