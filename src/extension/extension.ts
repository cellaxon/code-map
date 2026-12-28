import { basename, join } from 'node:path'
import * as vscode from 'vscode'
import { FILE_RULES } from '../core/file-rules'
import type { EndpointRef, MethodHit, Progress } from '../core/types'
import { progressText, toLocale, translator } from '../shared/messages'
import { Debounce } from './changes'
import { MapLinks } from './code-lens'
import { fillGaps } from './fill'
import { MapPanel, VIEW_TYPE } from './map-panel'
import { registerMcpServers } from './mcp-provider'
import type { PageContext } from './page-link'
import { Project } from './project'
import { reveal, settings } from './settings'
import { Sidebar, SIDEBAR_ID } from './sidebar'
import { UsageLog } from './usage-log'

/** The cursor rests this long before the side bar follows it. */
const CURSOR_MS = 200
/** Same as the activation events in package.json. */
const PROJECT_FILES = `**/{${FILE_RULES.flatMap((r) => r.projectFiles).join()}}`

/** For the integration test only. */
export interface TestApi {
  projects: ReadonlyMap<string, Project>
  panels: ReadonlyMap<Project, MapPanel>
  sidebar: Sidebar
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
  const projects = new Map<string, Project>()
  const panels = new Map<Project, MapPanel>()
  const mcpChanged = new vscode.EventEmitter<void>()
  const status = vscode.window.createStatusBarItem('codemap.status', vscode.StatusBarAlignment.Left)
  let statusShown = false
  const { version } = context.extension.packageJSON as { version: string }
  const pageContext: PageContext = {
    extensionUri: context.extensionUri,
    locale,
    t,
    usage,
    actions: {
      show: (project, target) => openMap(project, true).show(target),
      shown: (project, endpoint) => {
        const panel = panels.get(project)
        if (panel) panel.current = endpoint
        if (sidebar.shows(project)) sidebar.send({ event: 'current', endpoint })
      },
      list: async () => {
        await vscode.commands.executeCommand(`${SIDEBAR_ID}.focus`)
        sidebar.send({ event: 'search' })
      },
      fill: (project) => fillGaps(project.folder.uri.fsPath, { dist, storage: context.globalStorageUri.fsPath, locale, t }),
      method: () => showMethod(cursor),
      layout: { get: () => context.globalState.get('layout'), set: (layout) => void context.globalState.update('layout', layout) },
      settings: (project, set) => settings(project.folder.uri.fsPath, version, set),
      reveal: (project, what) => reveal(project.folder.uri.fsPath, what, context.extension.id),
      mapColumn: (project) => panels.get(project)?.panel.viewColumn,
    },
  }
  const sidebar = new Sidebar(pageContext)
  const folderProject = (uri: vscode.Uri): Project | undefined => {
    const folder = vscode.workspace.getWorkspaceFolder(uri)
    return folder && projects.get(folder.uri.toString())
  }
  const links = new MapLinks((uri) => (folderProject(uri)?.overview ? folderProject(uri) : undefined), t('ext.lens'), 'codemap.showLine')
  status.name = 'CELLAXON Code Map'
  status.command = 'codemap.openMap'
  context.subscriptions.push(log, mcpChanged, status, { dispose: () => projects.forEach((p) => p.dispose()) })

  // --- projects ----------------------------------------------------------------------------------------

  const projectOf = (folder: vscode.WorkspaceFolder): Project => {
    const key = folder.uri.toString()
    let project = projects.get(key)
    if (!project) {
      projects.set(key, (project = new Project(folder, dist, locale, log)))
      project.onDidChange(() => {
        updateStatus()
        links.refresh()
        void followCursor()
      })
      // The side bar has something to show only from now on.
      void vscode.commands.executeCommand('setContext', 'codemap.hasProject', true)
      if (!sidebar.current) sidebar.setProject(project)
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
    const found = await Promise.all(localFolders().map(async (f) => ((await vscode.workspace.findFiles(new vscode.RelativePattern(f, PROJECT_FILES), undefined, 1)).length ? f : undefined)))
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

  /** The list follows the map that is used. */
  function showInSidebar(project: Project): void {
    if (sidebar.shows(project)) return
    sidebar.setProject(project)
    const endpoint = panels.get(project)?.current
    if (endpoint) sidebar.send({ event: 'current', endpoint })
  }
  const attach = (panel: MapPanel): MapPanel => {
    panels.set(panel.project, panel)
    panel.panel.onDidDispose(() => {
      if (panels.get(panel.project) !== panel) return
      panels.delete(panel.project)
      if (sidebar.shows(panel.project)) sidebar.send({ event: 'current' })
    })
    panel.panel.onDidChangeViewState(() => {
      if (panel.panel.active) showInSidebar(panel.project)
    })
    return panel
  }
  const openMap = (project: Project, preserveFocus = false): MapPanel => {
    showInSidebar(project)
    const open = panels.get(project)
    if (!open) return attach(MapPanel.create(project, pageContext, preserveFocus))
    open.panel.reveal(undefined, preserveFocus)
    return open
  }

  // --- commands ----------------------------------------------------------------------------------------------

  const command = <A extends unknown[]>(id: string, run: (...args: A) => Promise<unknown>): void => {
    const guarded = (...args: A): Promise<unknown> =>
      run(...args).catch((e: unknown) => {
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

  interface Cursor {
    project: Project
    hit: MethodHit
  }
  const methodAtCursor = async (): Promise<Cursor | undefined> => {
    const editor = vscode.window.activeTextEditor
    const folder = editor && vscode.workspace.getWorkspaceFolder(editor.document.uri)
    if (!editor || folder?.uri.scheme !== 'file' || !FILE_RULES.some((r) => r.code.test(editor.document.uri.path))) return undefined
    const project = projectOf(folder)
    const hit = await project.request('methodAt', { file: project.relative(editor.document.uri), line: editor.selection.active.line + 1 })
    return hit ? { project, hit } : undefined
  }

  /** What the side bar shows. It stays while a view without a cursor, such as the map, is used. */
  let cursor: Cursor | undefined
  async function followCursor(): Promise<void> {
    if (!sidebar.visible) return
    const editor = vscode.window.activeTextEditor
    if (editor) {
      const found = await methodAtCursor().catch(() => undefined)
      if (editor !== vscode.window.activeTextEditor) return // moved on meanwhile
      cursor = found
    }
    const hit = cursor?.hit
    sidebar.send({ event: 'method', ...(hit ? { method: { label: hit.label, handles: hit.handles.length, reach: hit.reach.length } } : {}) })
  }
  const cursorMoved = new Debounce(CURSOR_MS, () => void followCursor())

  const pickEndpoint = async (endpoints: EndpointRef[], title: string): Promise<string | undefined> => {
    const picked = await vscode.window.showQuickPick(endpoints.map((e) => ({ label: `${e.http} ${e.path}`, id: e.id })), { title })
    return picked?.id
  }
  /** The path of a method that handles an endpoint; for any other, that of an endpoint that passes through it. */
  async function showMethod(at: Cursor | undefined): Promise<void> {
    if (!at) return void vscode.window.showInformationMessage(t('ext.noMethod'))
    const { project, hit } = at
    void usage.add(hit.handles.length ? 'method-path' : 'method-apis', project.folder.uri.fsPath)
    const endpoints = hit.handles.length ? hit.handles : hit.reach
    if (!endpoints.length) return void vscode.window.showInformationMessage(t('ext.noReach', { method: hit.label }))
    const endpoint = endpoints.length === 1 ? endpoints[0]?.id : await pickEndpoint(endpoints, t('ext.reachTitle', { method: hit.label }))
    if (endpoint) openMap(project).show({ endpoint, node: hit.id })
  }

  // None of these is in the command palette: they belong to the side bar, the status bar and the editor's menu.
  command('codemap.openMap', async () => {
    const project = await pickProject()
    if (!project) return
    await vscode.commands.executeCommand(`${SIDEBAR_ID}.focus`)
    openMap(project)
  })
  command('codemap.showMethod', async () => {
    const editor = vscode.window.activeTextEditor
    const folder = editor && vscode.workspace.getWorkspaceFolder(editor.document.uri)
    await showMethod(folder?.uri.scheme === 'file' ? await whileAnalysing(projectOf(folder), methodAtCursor) : undefined)
  })
  // Behind the links above the methods; it has no place of its own.
  command('codemap.showLine', async (uri: vscode.Uri, line: number) => {
    const project = folderProject(uri)
    const hit = await project?.request('methodAt', { file: project.relative(uri), line })
    await showMethod(project && hit ? { project, hit } : undefined)
  })
  command('codemap.reanalyse', async () => {
    const project = sidebar.current ?? (await pickProject())
    if (project) await whileAnalysing(project, () => project.reanalyse())
  })
  command('codemap.switchProject', async () => {
    const picked = await vscode.window.showQuickPick(localFolders().map((folder) => ({ label: folder.name, description: folder.uri.fsPath, folder })), { title: t('ext.pickFolder') })
    if (picked) showInSidebar(projectOf(picked.folder))
  })

  for (const page of ['help', 'settings'] as const) command(`codemap.${page}`, async () => sidebar.send({ event: 'page', page }))

  // --- life cycle -----------------------------------------------------------------------------------------------

  context.subscriptions.push(
    // The map comes back after a window reload; the page itself remembers what it showed.
    vscode.window.registerWebviewPanelSerializer(VIEW_TYPE, {
      deserializeWebviewPanel: async (panel, state: { project?: string } | undefined) => {
        const folders = localFolders()
        // Up to 0.1.3 the page kept the name of the folder on disk.
        const folder = folders.find((f) => f.uri.toString() === state?.project) ?? folders.find((f) => basename(f.uri.fsPath) === state?.project) ?? folders[0]
        if (folder) attach(new MapPanel(panel, projectOf(folder), pageContext))
        else panel.dispose()
      },
    }),
    vscode.window.registerWebviewViewProvider(SIDEBAR_ID, sidebar, { webviewOptions: { retainContextWhenHidden: true } }),
    sidebar.onDidShow(() => {
      const endpoint = [...panels.values()].find((p) => sidebar.shows(p.project))?.current
      if (endpoint) sidebar.send({ event: 'current', endpoint })
      void followCursor()
    }),
    cursorMoved,
    vscode.languages.registerCodeLensProvider(FILE_RULES.map((r) => ({ language: r.editorLanguage, scheme: 'file' })), links),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (links.affectedBy(e)) links.refresh()
    }),
    vscode.window.onDidChangeTextEditorSelection(({ textEditor }) => {
      if (textEditor === vscode.window.activeTextEditor) cursorMoved.hit()
    }),
    vscode.window.onDidChangeActiveTextEditor(() => cursorMoved.hit()),
    registerMcpServers(buildFolders, mcpChanged.event, dist, version, locale),
    vscode.workspace.onDidGrantWorkspaceTrust(() => {
      mcpChanged.fire()
      sidebar.send({ event: 'repository' })
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(({ removed }) => {
      for (const f of removed) {
        const key = f.uri.toString()
        const project = projects.get(key)
        if (!project) continue
        panels.get(project)?.panel.dispose()
        project.dispose()
        projects.delete(key)
        if (sidebar.shows(project)) sidebar.setProject([...projects.values()][0])
      }
      if (!projects.size) void vscode.commands.executeCommand('setContext', 'codemap.hasProject', false)
      updateStatus()
      mcpChanged.fire()
      void analyseAll()
    }),
  )
  void analyseAll()
  return context.extensionMode === vscode.ExtensionMode.Test ? { projects, panels, sidebar, status, statusShown: () => statusShown, usageFile: usage.file } : undefined
}
