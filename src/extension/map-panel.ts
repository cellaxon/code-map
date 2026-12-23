import { randomBytes } from 'node:crypto'
import * as vscode from 'vscode'
import type { Locale, Translate } from '../shared/messages'
import { pageHtml } from '../shared/page'
import { METHODS, type HostEvent, type RequestMessage, type Requests, type ResponseMessage } from '../shared/protocol'
import { openFile } from './open-file'
import type { Project } from './project'
import type { UsageLog } from './usage-log'

export const VIEW_TYPE = 'codemap.map'

export interface PanelContext {
  extensionUri: vscode.Uri
  locale: Locale
  t: Translate
  usage: UsageLog
}

/** The map view of one project in an editor tab. */
export class MapPanel {
  private readonly disposables: vscode.Disposable[] = []
  /** The page listens only after it has received the project; until then an event would be lost. */
  private listening = false
  private pending?: HostEvent
  /** The page has asked for the project and shows how far the analysis is. */
  private waiting = false

  static create(project: Project, context: PanelContext): MapPanel {
    const title = vscode.workspace.workspaceFolders?.length === 1 ? 'Code Map' : `Code Map: ${project.folder.name}`
    return new MapPanel(vscode.window.createWebviewPanel(VIEW_TYPE, title, vscode.ViewColumn.Active, { retainContextWhenHidden: true }), project, context)
  }

  constructor(
    readonly panel: vscode.WebviewPanel,
    readonly project: Project,
    private readonly context: PanelContext,
  ) {
    const { webview } = panel
    const assets = vscode.Uri.joinPath(context.extensionUri, 'dist', 'webview')
    const asset = (name: string): string => webview.asWebviewUri(vscode.Uri.joinPath(assets, name)).toString()
    webview.options = { enableScripts: true, localResourceRoots: [assets] }
    this.disposables.push(
      webview.onDidReceiveMessage((m: RequestMessage) => void this.receive(m)),
      project.onDidChange(() => {
        if (this.listening) this.send({ event: 'changed' })
      }),
    )
    this.disposables.push(
      project.onDidProgress((progress) => {
        if (this.waiting) this.send({ event: 'progress', progress })
      }),
    )
    panel.onDidDispose(() => this.disposables.forEach((d) => d.dispose()))
    const nonce = randomBytes(16).toString('base64')
    webview.html = pageHtml({
      scriptSrc: `'nonce-${nonce}'`,
      styleSrc: webview.cspSource,
      connectSrc: "'none'",
      scriptUri: asset('main.js'),
      styleUri: asset('main.css'),
      nonce,
      locale: context.locale,
    })
  }

  show(endpoint: string, node?: string): void {
    const event: HostEvent = { event: 'show', endpoint, ...(node ? { node } : {}) }
    if (this.listening) this.send(event)
    else this.pending = event
  }

  private send(message: HostEvent | ResponseMessage): void {
    void this.panel.webview.postMessage(message)
  }

  private async receive({ id, method, params }: RequestMessage): Promise<void> {
    if (method === 'project' && !this.listening) {
      this.waiting = true
      const { progress } = this.project
      if (progress) this.send({ event: 'progress', progress })
    }
    try {
      if (!METHODS.includes(method)) throw new Error(`unknown request: ${String(method)}`)
      this.send({ id, result: await this.answer(method, params) })
      if (method !== 'project') return
      this.listening = true
      if (this.pending) this.send(this.pending)
      this.pending = undefined
    } catch (e) {
      this.send({ id, error: e instanceof Error ? e.message : String(e) })
    } finally {
      if (method === 'project') this.waiting = false
    }
  }

  private async answer(method: RequestMessage['method'], params: unknown): Promise<unknown> {
    const { project, context } = this
    if (method === 'open' || method === 'confirm') void context.usage.add(method, project.folder.uri.fsPath)
    if (method !== 'open') return project.request(method, params as Requests[typeof method]['params'] & never)
    const { file, line } = await project.request('locate', params as Requests['open']['params'])
    await openFile(vscode.Uri.joinPath(project.folder.uri, file), line, this.panel.viewColumn, context.t)
    return null
  }
}
