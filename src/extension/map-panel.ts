import * as vscode from 'vscode'
import type { ShowTarget } from '../shared/protocol'
import { PageLink, type PageContext } from './page-link'
import type { Project } from './project'

export const VIEW_TYPE = 'codemap.map'

/** The map of one project in an editor tab. */
export class MapPanel {
  readonly link: PageLink
  /** The endpoint whose path is shown. */
  current?: string

  static create(project: Project, context: PageContext, preserveFocus: boolean): MapPanel {
    const title = vscode.workspace.workspaceFolders?.length === 1 ? 'Code Map' : `Code Map: ${project.folder.name}`
    return new MapPanel(vscode.window.createWebviewPanel(VIEW_TYPE, title, { viewColumn: vscode.ViewColumn.Active, preserveFocus }, { retainContextWhenHidden: true }), project, context)
  }

  constructor(
    readonly panel: vscode.WebviewPanel,
    readonly project: Project,
    context: PageContext,
  ) {
    this.link = new PageLink(panel.webview, 'main', project, context)
    panel.onDidDispose(() => this.link.dispose())
  }

  show(target: ShowTarget): void {
    this.link.send({ event: 'show', target })
  }
}
