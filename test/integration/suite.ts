// Runs inside the extension host of a real VS Code; see run.mjs.
import * as assert from 'node:assert/strict'
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as vscode from 'vscode'
import type { TestApi } from '../../src/extension/extension'
import type { MapPanel } from '../../src/extension/map-panel'
import type { RequestMessage } from '../../src/shared/protocol'

const report = (line: string): void => appendFileSync(process.env.CODEMAP_TEST_REPORT ?? 'report.txt', `${line}\n`)
const root = (): string => vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? ''
const JAVA = 'src/main/java/shop'

async function until<T>(what: string, get: () => T | undefined | false, ms = 20_000): Promise<T> {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) {
    const value = get()
    if (value) return value
  }
  throw new Error(`timed out waiting for ${what}`)
}

async function start(): Promise<TestApi> {
  const extension = vscode.extensions.getExtension<TestApi>('cellaxon.cellaxon-code-map')
  assert.ok(extension)
  return extension.activate()
}
const only = <T>(items: Iterable<T>): T => {
  const [first] = items
  assert.ok(first)
  return first
}
/** Records what the page asks for: proof that its script runs and what it shows. */
function requestsOf(panel: MapPanel): RequestMessage[] {
  const seen: RequestMessage[] = []
  panel.panel.webview.onDidReceiveMessage((m: RequestMessage) => seen.push(m))
  return seen
}
async function cursorAt(file: string, text: string): Promise<void> {
  const document = await vscode.workspace.openTextDocument(join(root(), JAVA, file))
  const at = document.positionAt(document.getText().indexOf(text))
  await vscode.window.showTextDocument(document, { viewColumn: vscode.ViewColumn.One, selection: new vscode.Range(at, at), preview: false })
}
const mcpTools = (): string[] => vscode.lm.tools.map((t) => t.name).filter((n) => n.startsWith('mcp_'))
/** Starts every known MCP server, as an agent session would. */
const startServers = (): Promise<unknown> =>
  // Older versions know only the first form.
  Promise.all(['cellaxon.cellaxon-code-map/CELLAXON Code Map', '*'].map((id) => vscode.commands.executeCommand('workbench.mcp.startServer', id, { autoTrustChanges: true, waitForLiveTools: true })))

const trusted: Record<string, () => Promise<void>> = {
  'analyses in the background and shows the status bar': async () => {
    const api = await start()
    const project = await until('a project', () => [...api.projects.values()][0])
    await until('the overview', () => project.overview)
    assert.ok(api.statusShown())
    assert.match(api.status.text, /\d+/)
  },
  'opens the map; its page loads under the security policy': async () => {
    const api = await start()
    await vscode.commands.executeCommand('codemap.openMap')
    const requests = requestsOf(only(api.panels.values()))
    // The page asks for the project, then for a path, and last for the APIs of the selected node.
    await until('the page', () => requests.some((r) => r.method === 'reach'))
  },
  'opens a file next to the map': async () => {
    const api = await start()
    const panel = only(api.panels.values())
    const [, project] = only(api.projects)
    const seen = await project.request('project', {})
    const endpoint = seen.endpoints[0]
    assert.ok(endpoint)
    const internals = panel as unknown as { receive(m: unknown): Promise<void> }
    await internals.receive({ id: -1, method: 'open', params: { file: endpoint.file, line: endpoint.line } })
    const editor = await until('the editor', () => vscode.window.visibleTextEditors.find((e) => e.document.uri.fsPath.endsWith('.java')))
    assert.equal(editor.selection.active.line + 1, endpoint.line)
    assert.notEqual(editor.viewColumn, panel.panel.viewColumn)
    // A name that was not analysed is refused.
    const before = vscode.window.visibleTextEditors.length
    await internals.receive({ id: -2, method: 'open', params: { file: '../../outside.txt', line: 1 } })
    assert.equal(vscode.window.visibleTextEditors.length, before)
  },
  'shows the path of the method at the cursor': async () => {
    const api = await start()
    const requests = requestsOf(only(api.panels.values()))
    await cursorAt('OrderController.java', 'create(')
    await vscode.commands.executeCommand('codemap.showMethodPath')
    await until('the path', () => requests.some((r) => r.method === 'reach'))
    const [, project] = only(api.projects)
    const document = vscode.window.visibleTextEditors.find((e) => e.document.uri.fsPath.endsWith('OrderController.java'))
    assert.ok(document)
    const hit = await project.request('methodAt', { file: `${JAVA}/OrderController.java`, line: document.selection.active.line + 1 })
    assert.equal(hit?.handles.length, 1)
  },
  'follows files that change behind the editor': async () => {
    const api = await start()
    const [, project] = only(api.projects)
    const before = project.overview?.endpoints ?? 0
    const folder = join(root(), JAVA, 'added')
    mkdirSync(folder)
    writeFileSync(join(folder, 'AddedController.java'), 'package shop.added;\nimport org.springframework.web.bind.annotation.*;\n@RestController class AddedController { @GetMapping("/added") String get() { return ""; } }\n')
    await until('the new endpoint', () => project.overview?.endpoints === before + 1)
    rmSync(folder, { recursive: true })
    await until('the endpoint to go', () => project.overview?.endpoints === before)
  },
  'tells how many files have been read': async () => {
    const api = await start()
    const [, project] = only(api.projects)
    const phases: string[] = []
    const listener = project.onDidProgress((p) => phases.push(p.phase === 'read' ? `read ${p.done} of ${p.total}` : p.phase))
    await project.reanalyse()
    listener.dispose()
    assert.equal(phases[0], 'scan')
    assert.match(phases.find((p) => p.startsWith('read')) ?? '', /^read 0 of [1-9]/)
    assert.equal(phases.at(-1), 'build')
    assert.equal(project.progress, undefined)
  },
  'keeps the extension host responsive while it analyses': async () => {
    const api = await start()
    const project = await until('a project', () => [...api.projects.values()][0])
    await project.ready()
    let worst = 0
    let last = performance.now()
    const timer = setInterval(() => {
      const now = performance.now()
      worst = Math.max(worst, now - last - 10)
      last = now
    }, 10)
    const started = last
    await project.reanalyse()
    clearInterval(timer)
    report(`     longest pause ${worst.toFixed(0)} ms in ${(performance.now() - started).toFixed(0)} ms`)
    assert.ok(worst < 250)
  },
  'offers the MCP server, whose tools answer': async () => {
    // The servers become known some time after activation, and starting an unknown one does nothing.
    const retry = setInterval(() => void startServers(), 1000)
    const name = await until('the tools', () => mcpTools().find((n) => n.endsWith('list_endpoints'))).finally(() => clearInterval(retry))
    assert.equal(mcpTools().length, 7)
    const result = await vscode.lm.invokeTool(name, { input: {}, toolInvocationToken: undefined })
    const text = result.content.map((c) => (c instanceof vscode.LanguageModelTextPart ? c.value : '')).join('')
    assert.match(text, /\/orders/)
  },
  'notes the actions without naming anything': async () => {
    const { usageFile } = await start()
    const text = await until('the log', () => existsSync(usageFile) && readFileSync(usageFile, 'utf8'))
    assert.deepEqual(new Set(text.trim().split('\n').map((l) => (JSON.parse(l) as { action: string }).action)), new Set(['open', 'method-path']))
    assert.doesNotMatch(text, /shop|Order/)
  },
}

const untrusted: Record<string, () => Promise<void>> = {
  'shows the map but offers no MCP server': async () => {
    assert.equal(vscode.workspace.isTrusted, false)
    const api = await start()
    const project = await until('a project', () => [...api.projects.values()][0])
    await until('the overview', () => project.overview)
    await Promise.race([startServers(), new Promise((r) => setTimeout(r, 5000))])
    assert.deepEqual(mcpTools(), [])
  },
}

export async function run(): Promise<void> {
  let failed = 0
  const tests = process.env.CODEMAP_TEST_MODE === 'untrusted' ? untrusted : trusted
  for (const [name, test] of Object.entries(tests)) {
    if (!name.includes(process.env.CODEMAP_TEST_ONLY ?? '')) continue
    const started = performance.now()
    try {
      await Promise.race([test(), new Promise((_, fail) => setTimeout(() => fail(new Error('timed out')), 120_000))])
      report(`ok   ${name} (${Math.round(performance.now() - started)} ms)`)
    } catch (e) {
      failed++
      report(`FAIL ${name}\n     ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`)
    }
  }
  if (failed) throw new Error(`${failed} failed`)
}
