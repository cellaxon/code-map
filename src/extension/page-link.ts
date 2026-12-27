import { randomBytes } from 'node:crypto'
import * as vscode from 'vscode'
import type { Locale, Translate } from '../shared/messages'
import { toLayout, type Layout } from '../shared/layout'
import { pageHtml } from '../shared/page'
import { METHODS, VIEW_METHODS, type HostEvent, type RequestMessage, type Requests, type ResponseMessage, type SettingsInfo, type ShowTarget, type ViewMethod } from '../shared/protocol'
import { openFile } from './open-file'
import type { Project } from './project'
import type { UsageLog } from './usage-log'

/** What a page can ask of the window around it. */
export interface ViewActions {
  show: (project: Project, target: ShowTarget) => void
  shown: (project: Project, endpoint: string) => void
  list: () => Promise<void>
  fill: (project: Project) => Promise<void>
  method: () => Promise<void>
  layout: { get: () => Layout | undefined; set: (layout: Layout) => void }
  settings: (project: Project, set: Requests['settings']['params']['set']) => Promise<SettingsInfo>
  reveal: (project: Project, what: Requests['reveal']['params']['what']) => Promise<void>
  /** Where the map of a project is; files open beside it. */
  mapColumn: (project: Project) => vscode.ViewColumn | undefined
}

export interface PageContext {
  extensionUri: vscode.Uri
  locale: Locale
  t: Translate
  usage: UsageLog
  actions: ViewActions
}

/** Fills a webview with one of the two pages and connects it to a project. */
export class PageLink implements vscode.Disposable {
  private readonly disposables: vscode.Disposable[] = []
  /** The page listens only after it has received the project; until then an event would be lost. */
  private listening = false
  /** The last event of each kind that came too early. */
  private readonly pending = new Map<HostEvent['event'], HostEvent>()
  /** The page has asked for the project and shows how far the analysis is. */
  private waiting = false
  /** The page shows that the analysis failed. It asks again when a later one succeeds. */
  private failed = false
  private disposed = false

  constructor(
    private readonly webview: vscode.Webview,
    page: 'main' | 'sidebar',
    readonly project: Project,
    private readonly context: PageContext,
  ) {
    const assets = vscode.Uri.joinPath(context.extensionUri, 'dist', 'webview')
    const asset = (name: string): string => webview.asWebviewUri(vscode.Uri.joinPath(assets, name)).toString()
    webview.options = { enableScripts: true, localResourceRoots: [assets] }
    this.disposables.push(
      webview.onDidReceiveMessage((m: RequestMessage) => void this.receive(m)),
      project.onDidChange(() => {
        if (this.listening || this.failed) this.post({ event: 'changed' })
      }),
      project.onDidMove(() => {
        if (this.listening) this.post({ event: 'repository' })
      }),
      project.onDidProgress((progress) => {
        if (this.waiting) this.post({ event: 'progress', progress })
      }),
    )
    const nonce = randomBytes(16).toString('base64')
    webview.html = pageHtml({
      scriptSrc: `'nonce-${nonce}'`,
      styleSrc: webview.cspSource,
      connectSrc: "'none'",
      scriptUri: asset(`${page}.js`),
      styleUri: asset('main.css'),
      nonce,
      locale: context.locale,
      folder: project.folder.uri.toString(),
      layout: toLayout(context.actions.layout.get()),
    })
  }

  send(event: HostEvent): void {
    // Help and settings can be read while the analysis runs.
    if (this.listening || (this.waiting && event.event === 'page')) this.post(event)
    else this.pending.set(event.event, event)
  }

  private post(message: HostEvent | ResponseMessage): void {
    // The webview may belong to the page of another project by now.
    if (!this.disposed) void this.webview.postMessage(message)
  }

  async receive({ id, method, params }: RequestMessage): Promise<void> {
    if (method === 'project' && !this.listening) {
      this.waiting = true
      this.failed = false
      const { progress } = this.project
      if (progress) this.post({ event: 'progress', progress })
    }
    try {
      this.post({ id, result: await this.answer(method, params) })
      if (method !== 'project') return
      this.listening = true
      for (const event of this.pending.values()) this.post(event)
      this.pending.clear()
    } catch (e) {
      if (method === 'project' && !this.listening) this.failed = true
      this.post({ id, error: e instanceof Error ? e.message : String(e) })
    } finally {
      if (method === 'project') this.waiting = false
    }
  }

  private async answer(method: RequestMessage['method'], params: unknown): Promise<unknown> {
    const { project, context } = this
    if (VIEW_METHODS.some((m) => m === method)) return this.act(method as ViewMethod, params)
    if (!METHODS.some((m) => m === method)) throw new Error(`unknown request: ${String(method)}`)
    // Git may run what the settings of the repository name.
    if (method === 'impact' && !vscode.workspace.isTrusted) throw new Error(context.t('changes.untrusted'))
    if (method === 'open' || method === 'confirm' || method === 'check') void context.usage.add(method, project.folder.uri.fsPath)
    if (method !== 'open') return project.request(method as Exclude<typeof method, ViewMethod>, params as never)
    const { file, line } = await project.request('locate', params as Requests['open']['params'])
    await openFile(vscode.Uri.joinPath(project.folder.uri, file), line, context.actions.mapColumn(project), context.t)
    return null
  }

  private async act(method: ViewMethod, params: unknown): Promise<SettingsInfo | null> {
    const { project } = this
    const { actions } = this.context
    if (method === 'show') actions.show(project, (params as Requests['show']['params']).target)
    else if (method === 'shown') actions.shown(project, (params as Requests['shown']['params']).endpoint)
    else if (method === 'list') await actions.list()
    else if (method === 'fill') await actions.fill(project)
    else if (method === 'settings') return actions.settings(project, (params as Requests['settings']['params']).set)
    else if (method === 'reveal') await actions.reveal(project, (params as Requests['reveal']['params']).what)
    else if (method === 'layout') actions.layout.set(toLayout(params))
    else await actions.method()
    return null
  }

  dispose(): void {
    this.disposed = true
    for (const d of this.disposables) d.dispose()
  }
}
