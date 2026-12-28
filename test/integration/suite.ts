// Runs inside the extension host of a real VS Code; see run.mjs.
import * as assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as vscode from 'vscode'
import type { TestApi } from '../../src/extension/extension'
import { PageLink } from '../../src/extension/page-link'
import type { Project } from '../../src/extension/project'
import type { Impact } from '../../src/core/types'
import type { RequestMessage, SettingsInfo } from '../../src/shared/protocol'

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
function requestsOf(webview: vscode.Webview): RequestMessage[] {
  const seen: RequestMessage[] = []
  webview.onDidReceiveMessage((m: RequestMessage) => seen.push(m))
  return seen
}
/** Collects the results that a page is sent. */
function answersOf(link: PageLink | undefined): { link: PageLink; answers: unknown[] } {
  assert.ok(link)
  const answers: unknown[] = []
  const inner = link as unknown as { post(m: object): void }
  const post = inner.post.bind(link)
  inner.post = (m) => {
    if ('result' in m) answers.push(m.result)
    post(m)
  }
  return { link, answers }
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
    const requests = requestsOf(only(api.panels.values()).panel.webview)
    // The page asks for the project, then for a path, and last for the APIs of the selected node.
    await until('the page', () => requests.some((r) => r.method === 'reach'))
  },
  'shows what is picked in the side bar, and marks what the map shows': async () => {
    const api = await start()
    const panel = only(api.panels.values())
    // Opening the map brought up the list.
    const link = await until('the list', () => api.sidebar.visible && api.sidebar.link)
    const { endpoints } = await link.project.request('project', {})
    const other = await until('another endpoint', () => endpoints.find((e) => e.id !== panel.current))
    await link.receive({ id: -1, method: 'show', params: { target: { endpoint: other.id } } })
    await until('its path', () => panel.current === other.id)
    // Without a map tab, picking opens one.
    panel.panel.dispose()
    assert.equal(api.panels.size, 0)
    await link.receive({ id: -2, method: 'show', params: { target: { endpoint: other.id } } })
    await until('a new map', () => [...api.panels.values()][0]?.current === other.id)
  },
  'shows and changes the settings': async () => {
    const { link, answers } = answersOf((await start()).sidebar.link)
    await link.receive({ id: -1, method: 'settings', params: {} })
    const before = answers.at(-1) as SettingsInfo
    assert.equal(before.records, join(root(), '.codemap', 'links.json'))
    assert.equal(before.recordsExist, false)
    assert.equal(before.openWith, 'vscode')
    await link.receive({ id: -2, method: 'settings', params: { set: { openWith: 'idea' } } })
    assert.equal((answers.at(-1) as SettingsInfo).openWith, 'idea')
    await link.receive({ id: -3, method: 'settings', params: { set: { openWith: 'vscode' } } })
    assert.equal(vscode.workspace.getConfiguration('codemap').get('openWith'), 'vscode')
  },
  'has its commands in menus, not in the palette': async () => {
    const all = await vscode.commands.getCommands(true)
    for (const name of ['openMap', 'showMethod', 'reanalyse', 'switchProject', 'settings', 'help']) assert.ok(all.includes(`codemap.${name}`), name)
  },
  'opens a file next to the map': async () => {
    const api = await start()
    const panel = only(api.panels.values())
    const [, project] = only(api.projects)
    const seen = await project.request('project', {})
    const endpoint = seen.endpoints[0]
    assert.ok(endpoint)
    const { link } = panel
    await link.receive({ id: -1, method: 'open', params: { file: endpoint.file, line: endpoint.line } })
    const editor = await until('the editor', () => vscode.window.visibleTextEditors.find((e) => e.document.uri.fsPath.endsWith('.java')))
    assert.equal(editor.selection.active.line + 1, endpoint.line)
    assert.notEqual(editor.viewColumn, panel.panel.viewColumn)
    // A name that was not analysed is refused.
    const before = vscode.window.visibleTextEditors.length
    await link.receive({ id: -2, method: 'open', params: { file: '../../outside.txt', line: 1 } })
    assert.equal(vscode.window.visibleTextEditors.length, before)
  },
  'recovers when the first analysis failed, and is silent once it is replaced': async () => {
    const api = await start()
    const { project } = only(api.panels.values())
    const sent: object[] = []
    let fails = true
    const changed = new vscode.EventEmitter<void>()
    const page = { html: '', cspSource: '', options: {}, asWebviewUri: (u: vscode.Uri) => u, onDidReceiveMessage: () => ({ dispose: () => undefined }), postMessage: async (m: object) => sent.push(m) }
    const stub = { folder: project.folder, onDidChange: changed.event, onDidMove: project.onDidMove, onDidProgress: project.onDidProgress, request: async () => (fails ? Promise.reject(new Error('no')) : {}) }
    const known = only(api.panels.values()).link as unknown as { context: never }
    const link = new PageLink(page as unknown as vscode.Webview, 'main', stub as unknown as Project, known.context)
    await link.receive({ id: 1, method: 'project', params: {} })
    link.send({ event: 'show', target: { endpoint: 'x' } })
    assert.deepEqual(sent, [{ id: 1, error: 'no' }])
    fails = false
    changed.fire()
    assert.deepEqual(sent.at(-1), { event: 'changed' })
    await link.receive({ id: 2, method: 'project', params: {} })
    assert.deepEqual(sent.slice(2), [{ id: 2, result: {} }, { event: 'show', target: { endpoint: 'x' } }])
    const late = link.receive({ id: 3, method: 'project', params: {} })
    link.dispose()
    await late
    assert.equal(sent.length, 4)
  },
  'shows the path of the method at the cursor': async () => {
    const api = await start()
    const requests = requestsOf(only(api.panels.values()).panel.webview)
    await cursorAt('OrderController.java', 'create(')
    await vscode.commands.executeCommand('codemap.showMethod')
    await until('the path', () => requests.some((r) => r.method === 'reach'))
    const [, project] = only(api.projects)
    const document = vscode.window.visibleTextEditors.find((e) => e.document.uri.fsPath.endsWith('OrderController.java'))
    assert.ok(document)
    const hit = await project.request('methodAt', { file: `${JAVA}/OrderController.java`, line: document.selection.active.line + 1 })
    assert.equal(hit?.handles.length, 1)
  },
  'puts a link to the map above the methods of a controller': async () => {
    const api = await start()
    const document = await vscode.workspace.openTextDocument(join(root(), JAVA, 'OrderController.java'))
    const links = async (): Promise<vscode.CodeLens[]> => {
      const all = await vscode.commands.executeCommand<vscode.CodeLens[]>('vscode.executeCodeLensProvider', document.uri, 100)
      return all.filter((l) => l.command?.command === 'codemap.showLine')
    }
    const found = await links()
    assert.deepEqual(found.map((l) => /@(\w+)/.exec(document.lineAt(l.range.start.line).text)?.[1]), ['GetMapping', 'PostMapping', 'GetMapping'])
    const [, project] = only(api.projects)
    const { endpoints } = await project.request('project', {})
    for (const { command } of found) {
      await vscode.commands.executeCommand(command?.command ?? '', ...(command?.arguments ?? []))
      const name = document.lineAt((command?.arguments?.[1] as number) - 1).text
      await until('its path', () => name.includes(`${endpoints.find((e) => e.id === only(api.panels.values()).current)?.handler.split('.')[1]}(`))
    }
    const config = vscode.workspace.getConfiguration('codemap')
    await config.update('codeLens', false, vscode.ConfigurationTarget.Global)
    assert.deepEqual(await links(), [])
    await config.update('codeLens', undefined, vscode.ConfigurationTarget.Global)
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
  'reads a Rust project beside the Java one': async () => {
    const api = await start()
    const [, project] = only(api.projects)
    const before = project.overview?.endpoints ?? 0
    const main = join(root(), 'stock', 'src', 'main.rs')
    mkdirSync(join(root(), 'stock', 'src'), { recursive: true })
    writeFileSync(join(root(), 'stock', 'Cargo.toml'), '[package]\nname = "stock"\n')
    writeFileSync(main, 'use axum::{routing::get, Router};\nfn router() -> Router { Router::new().route("/stock", get(list)) }\nasync fn list() { sqlx::query("select * from stock").fetch_all(&pool()).await; }\n')
    await until('the new endpoint', () => project.overview?.endpoints === before + 1)
    const { endpoints } = await project.request('project', {})
    assert.deepEqual(endpoints.filter((e) => e.path === '/stock').map((e) => [e.handler, e.data]), [['stock.list', true]])
    const document = await vscode.workspace.openTextDocument(main)
    const lenses = await vscode.commands.executeCommand<vscode.CodeLens[]>('vscode.executeCodeLensProvider', document.uri, 100)
    assert.deepEqual(lenses.filter((l) => l.command?.command === 'codemap.showLine').map((l) => l.range.start.line), [2])
    rmSync(join(root(), 'stock'), { recursive: true })
    await until('the endpoint to go', () => project.overview?.endpoints === before)
  },
  'notes that a gap needs nothing, and takes it back': async () => {
    const api = await start()
    const [, project] = only(api.projects)
    const { link, answers } = answersOf(api.sidebar.link)
    const file = `${JAVA}/Unused.java`
    const gaps = async () => (await project.request('project', {})).gaps.entryCandidates.filter((c) => c.file === file)
    const before = project.overview?.gaps ?? 0
    writeFileSync(join(root(), file), 'package shop;\nclass Unused {\n  OrderMapper orderMapper;\n  void old() { orderMapper.deleteExpired(); }\n}\n')
    await until('the gap', () => project.overview?.gaps === before + 1)
    const [gap] = await gaps()
    assert.ok(gap)
    await link.receive({ id: -1, method: 'check', params: { file, line: gap.line, note: '' } })
    assert.deepEqual(await gaps(), [])
    const records = join(root(), '.codemap', 'links.json')
    const { entries } = JSON.parse(readFileSync(records, 'utf8')) as { entries: { id: string; type: string; addedBy: string }[] }
    assert.deepEqual(entries.map((r) => [r.type, r.addedBy]), [['checked', 'human']])
    await link.receive({ id: -2, method: 'uncheck', params: { id: entries[0]?.id ?? '' } })
    assert.equal((await gaps()).length, 1)
    // The page has read the project again in between.
    assert.equal(answers.filter((x) => x === null).length, 2)
    rmSync(join(root(), file))
    rmSync(join(root(), '.codemap'), { recursive: true })
    await until('the gap to go', () => project.overview?.gaps === before)
  },
  'tells which APIs a change affects, and notices a commit': async () => {
    const api = await start()
    const [, project] = only(api.projects)
    const { link, answers } = answersOf(api.sidebar.link)
    const file = join(root(), JAVA, 'OrderService.java')
    const before = readFileSync(file, 'utf8')
    writeFileSync(file, before.replace('orderMapper.selectOrder(id)', 'orderMapper.selectOrder(id + 1)'))
    await link.receive({ id: -1, method: 'impact', params: { base: '' } })
    const impact = answers.at(-1) as Impact
    assert.deepEqual(impact.code.map((c) => c.label), ['OrderService.find'])
    assert.deepEqual(impact.apis.map((e) => `${e.http} ${e.path}`), ['GET /orders/{id}'])
    let moved = 0
    const listener = project.onDidMove(() => moved++)
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qam', 'x'], { cwd: root() })
    await until('the commit to be noticed', () => moved)
    listener.dispose()
    await link.receive({ id: -2, method: 'impact', params: { base: '' } })
    assert.deepEqual((answers.at(-1) as Impact).code, [])
    writeFileSync(file, before)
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
    assert.equal(mcpTools().length, 9)
    const result = await vscode.lm.invokeTool(name, { input: {}, toolInvocationToken: undefined })
    const text = result.content.map((c) => (c instanceof vscode.LanguageModelTextPart ? c.value : '')).join('')
    assert.match(text, /\/orders/)
  },
  'notes the actions without naming anything': async () => {
    const { usageFile } = await start()
    const text = await until('the log', () => existsSync(usageFile) && readFileSync(usageFile, 'utf8'))
    assert.deepEqual(new Set(text.trim().split('\n').map((l) => (JSON.parse(l) as { action: string }).action)), new Set(['open', 'method-path', 'check']))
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
    await vscode.commands.executeCommand('codemap.openMap')
    const link = await until('the list', () => api.sidebar.link)
    const { answers } = answersOf(link)
    await link.receive({ id: -1, method: 'impact', params: { base: '' } })
    assert.deepEqual(answers, [])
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
