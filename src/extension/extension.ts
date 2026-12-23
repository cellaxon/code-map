import { join } from 'node:path'
import * as vscode from 'vscode'
import type { EndpointRef, MethodHit, Progress } from '../core/types'
import { progressText, toLocale, translator } from '../shared/messages'
import { MapPanel, VIEW_TYPE, type PanelContext } from './map-panel'
import { registerMcpServers } from './mcp-provider'
import { Project } from './project'
import { UsageLog } from './usage-log'

const BUILD_FILES = '**/{pom.xml,build.gradle,build.gradle.kts}'

/** For the integration test only. */
export interface TestApi {
  projects: ReadonlyMap<string, Project>
  panels: ReadonlyMap<Project, MapPanel>
  status: vscode.StatusBarItem
  statusShown: () => boolean
  usageFile: string
}

export function activate(context: vscode.ExtensionContext): TestApi | undefined {
  const locale = toLocale(vscode.env.language)
  const t = translator(locale)
  const dist = join(context.extensionPath, 'dist')
  const log = vscode.window.createOutputChannel('CELLAXON Code Map', { log: true })
  const usage = new UsageLog(context.globalStorageUri.fsPath, (e) => log.warn(String(e)))
  const panelContext: PanelContext = { extensionUri: context.extensionUri, locale, t, usage }
  const projects = new Map<string, Project>()
  const panels = new Map<Project, MapPanel>()
  const mcpChanged = new vscode.EventEmitter<void>()
  const status = vscode.window.createStatusBarItem('codemap.status', vscode.StatusBarAlignment.Left)
  let statusShown = false
  status.name = 'CELLAXON Code Map'
  status.command = 'codemap.openMap'
  context.subscriptions.push(log, mcpChanged, status, { dispose: () => projects.forEach((p) => p.dispose()) })

  // --- projects ----------------------------------------------------------------------------------------

  const projectOf = (folder: vscode.WorkspaceFolder): Project => {
    const key = folder.uri.toString()
    let project = projects.get(key)
    if (!project) {
      projects.set(key, (project = new Project(folder, dist, locale, log)))
      project.onDidChange(updateStatus)
    }
    return project
  }

  /** Only for folders in which something was found: the extension also wakes up in other Java projects. */
  function updateStatus(): void {
    let endpoints = 0
    let gaps = 0
    for (const { overview } of projects.values()) {
      endpoints += overview?.endpoints ?? 0
      gaps += overview?.gaps ?? 0
    }
    statusShown = endpoints > 0
    if (!statusShown) return status.hide()
    status.text = `$(type-hierarchy) ${t(gaps ? 'ext.statusGaps' : 'ext.status', { endpoints, gaps })}`
    status.show()
  }

  const localFolders = (): vscode.WorkspaceFolder[] => (vscode.workspace.workspaceFolders ?? []).filter((f) => f.uri.scheme === 'file')
  const buildFolders = async (): Promise<vscode.WorkspaceFolder[]> => {
    const found = await Promise.all(localFolders().map(async (f) => ((await vscode.workspace.findFiles(new vscode.RelativePattern(f, BUILD_FILES), undefined, 1)).length ? f : undefined)))
    return found.filter((f) => f !== undefined)
  }
  const analyseAll = async (): Promise<void> => {
    for (const folder of await buildFolders()) {
      const project = projectOf(folder)
      await whileAnalysing(project, () => project.ready()).then(undefined, (e: unknown) => log.error(e instanceof Error ? e : String(e)))
    }
  }

  const pickProject = async (): Promise<Project | undefined> => {
    const folders = localFolders()
    if (!folders.length) {
      void vscode.window.showInformationMessage(t('ext.noFolder'))
      return undefined
    }
    const active = vscode.window.activeTextEditor && vscode.workspace.getWorkspaceFolder(vscode.window.activeTextEditor.document.uri)
    const candidates = folders.length === 1 ? folders : folders.filter((f) => projects.get(f.uri.toString())?.overview?.endpoints)
    const only = folders.find((f) => f === active) ?? (candidates.length === 1 ? candidates[0] : undefined)
    if (only) return projectOf(only)
    const picked = await vscode.window.showQuickPick((candidates.length ? candidates : folders).map((folder) => ({ label: folder.name, description: folder.uri.fsPath, folder })), { title: t('ext.pickFolder') })
    return picked && projectOf(picked.folder)
  }

  // --- map -----------------------------------------------------------------------------------------------

  const attach = (panel: MapPanel): MapPanel => {
    panels.set(panel.project, panel)
    panel.panel.onDidDispose(() => {
      if (panels.get(panel.project) === panel) panels.delete(panel.project)
    })
    return panel
  }
  const openMap = (project: Project): MapPanel => {
    const open = panels.get(project)
    if (!open) return attach(MapPanel.create(project, panelContext))
    open.panel.reveal()
    return open
  }

  // --- commands ----------------------------------------------------------------------------------------------

  const command = (id: string, run: () => Promise<unknown>): void => {
    const guarded = (): Promise<unknown> =>
      run().catch((e: unknown) => {
        log.error(e instanceof Error ? e : String(e))
        void vscode.window.showErrorMessage(t('ext.failed', { message: e instanceof Error ? e.message : String(e) }))
      })
    context.subscriptions.push(vscode.commands.registerCommand(id, guarded))
  }
  const whileAnalysing = <T>(project: Project, work: () => Promise<T>): Thenable<T> =>
    vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: 'Code Map' }, async (shown) => {
      const show = (p: Progress): void => shown.report({ message: progressText(t, p) })
      if (project.progress) show(project.progress)
      else shown.report({ message: t('ui.loading') })
      const listener = project.onDidProgress(show)
      try {
        return await work()
      } finally {
        listener.dispose()
      }
    })

  const methodAtCursor = async (): Promise<{ project: Project; hit: MethodHit } | undefined> => {
    const editor = vscode.window.activeTextEditor
    const folder = editor && vscode.workspace.getWorkspaceFolder(editor.document.uri)
    const project = folder?.uri.scheme === 'file' ? projectOf(folder) : undefined
    const at = editor && project && { file: project.relative(editor.document.uri), line: editor.selection.active.line + 1 }
    const hit = at && (await whileAnalysing(project, () => project.request('methodAt', at)))
    if (project && hit) return { project, hit }
    void vscode.window.showInformationMessage(t('ext.noMethod'))
    return undefined
  }
  const pickEndpoint = async (endpoints: EndpointRef[], title: string): Promise<string | undefined> => {
    const picked = await vscode.window.showQuickPick(endpoints.map((e) => ({ label: `${e.http} ${e.path}`, id: e.id })), { title })
    return picked?.id
  }
  const showReach = async (project: Project, hit: MethodHit): Promise<void> => {
    if (!hit.reach.length) return void vscode.window.showInformationMessage(t('ext.noReach', { method: hit.label }))
    const endpoint = await pickEndpoint(hit.reach, t('ext.reachTitle', { method: hit.label }))
    if (endpoint) openMap(project).show(endpoint, hit.id)
  }

  command('codemap.openMap', async () => {
    const project = await pickProject()
    if (project) openMap(project)
  })
  command('codemap.showMethodPath', async () => {
    const found = await methodAtCursor()
    if (!found) return
    const { project, hit } = found
    void usage.add('method-path', project.folder.uri.fsPath)
    if (!hit.handles.length) return showReach(project, hit)
    const endpoint = hit.handles.length === 1 ? hit.handles[0]?.id : await pickEndpoint(hit.handles, hit.label)
    if (endpoint) openMap(project).show(endpoint, hit.id)
  })
  command('codemap.showMethodApis', async () => {
    const found = await methodAtCursor()
    if (!found) return
    void usage.add('method-apis', found.project.folder.uri.fsPath)
    await showReach(found.project, found.hit)
  })
  command('codemap.reanalyse', async () => {
    const project = await pickProject()
    if (project) await whileAnalysing(project, () => project.reanalyse())
  })

  // --- life cycle -----------------------------------------------------------------------------------------------

  context.subscriptions.push(
    // The map comes back after a window reload; the page itself remembers what it showed.
    vscode.window.registerWebviewPanelSerializer(VIEW_TYPE, {
      deserializeWebviewPanel: async (panel, state: { project?: string } | undefined) => {
        const folders = localFolders()
        const folder = folders.find((f) => f.name === state?.project) ?? folders[0]
        if (folder) attach(new MapPanel(panel, projectOf(folder), panelContext))
        else panel.dispose()
      },
    }),
    registerMcpServers(buildFolders, mcpChanged.event, dist, (context.extension.packageJSON as { version: string }).version, locale),
    vscode.workspace.onDidGrantWorkspaceTrust(() => mcpChanged.fire()),
    vscode.workspace.onDidChangeWorkspaceFolders(({ removed }) => {
      for (const f of removed) {
        const key = f.uri.toString()
        const project = projects.get(key)
        if (!project) continue
        panels.get(project)?.panel.dispose()
        project.dispose()
        projects.delete(key)
      }
      updateStatus()
      mcpChanged.fire()
      void analyseAll()
    }),
  )
  void analyseAll()
  return context.extensionMode === vscode.ExtensionMode.Test ? { projects, panels, status, statusShown: () => statusShown, usageFile: usage.file } : undefined
}
