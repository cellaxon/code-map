import * as vscode from 'vscode'
import type { HostEvent } from '../shared/protocol'
import { PageLink, type PageContext } from './page-link'
import type { Project } from './project'

/** Same as in package.json. */
export const SIDEBAR_ID = 'codemap.list'

/** The list of APIs and gaps in the side bar. It shows one project at a time. */
export class Sidebar implements vscode.WebviewViewProvider {
  link?: PageLink
  private view?: vscode.WebviewView
  private project?: Project
  private readonly shown = new vscode.EventEmitter<void>()
  /** It has become visible, or shows another project. */
  readonly onDidShow = this.shown.event

  constructor(private readonly context: PageContext) {}

  get visible(): boolean {
    return this.view?.visible ?? false
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view
    view.onDidDispose(() => {
      this.link?.dispose()
      delete this.link
      delete this.view
    })
    view.onDidChangeVisibility(() => {
      if (view.visible) this.shown.fire()
    })
    this.connect()
  }

  setProject(project: Project | undefined): void {
    if (project === this.project) return
    if (project) this.project = project
    else delete this.project
    this.connect()
  }

  shows(project: Project): boolean {
    return this.project === project
  }

  get current(): Project | undefined {
    return this.project
  }

  send(event: HostEvent): void {
    this.link?.send(event)
  }

  private connect(): void {
    this.link?.dispose()
    delete this.link
    if (!this.view || !this.project) return
    if ((vscode.workspace.workspaceFolders?.length ?? 0) > 1) this.view.description = this.project.folder.name
    this.link = new PageLink(this.view.webview, 'sidebar', this.project, this.context)
    this.shown.fire()
  }
}
