import { join, relative, sep } from 'node:path'
import * as vscode from 'vscode'
import type { Progress } from '../core/types'
import { affectsMap, Coalescer, Debounce, type ChangeKind } from './changes'
import { gitFolderOf, repositoryOf } from './settings'
import { WorkerClient } from './worker-client'
import type { Overview, WorkerMethod, WorkerRequests } from './worker-protocol'

const QUIET_MS = 1500
/** Written by a commit, a checkout and a reset, but not when Git only looks. */
const GIT_FILES = '{HEAD,ORIG_HEAD,COMMIT_EDITMSG}'

/** The map of one workspace folder, kept up to date while the window is open. */
export class Project implements vscode.Disposable {
  /** Empty until the first analysis has finished. */
  overview?: Overview
  /** Only while an analysis runs. */
  progress?: Progress
  private readonly worker: WorkerClient
  private readonly changed = new vscode.EventEmitter<void>()
  readonly onDidChange = this.changed.event
  private readonly progressed = new vscode.EventEmitter<Progress>()
  readonly onDidProgress = this.progressed.event
  private readonly moved = new vscode.EventEmitter<void>()
  /** Something was committed, or another branch is checked out. */
  readonly onDidMove = this.moved.event
  private readonly disposables: vscode.Disposable[] = [this.changed, this.progressed, this.moved]
  private readonly refreshes = new Coalescer<boolean>(
    async (full) => {
      const started = performance.now()
      try {
        this.overview = await this.worker.request('refresh', { full })
      } finally {
        delete this.progress
      }
      this.log.info(`${this.folder.name}: ${this.overview.endpoints} endpoints, ${this.overview.gaps} gaps, ${Math.round(performance.now() - started)} ms`)
      this.changed.fire()
    },
    (a, b) => a || b,
  )
  private started?: Promise<void>
  private watching = false

  constructor(
    readonly folder: vscode.WorkspaceFolder,
    dist: string,
    locale: string,
    private readonly log: vscode.LogOutputChannel,
  ) {
    this.worker = new WorkerClient(join(dist, 'worker.cjs'), { root: folder.uri.fsPath, wasmDir: dist, locale }, (p) => this.advance(p))
  }

  private advance(p: Progress): void {
    // The log shows where an analysis that never finished has stopped.
    if (p.phase !== this.progress?.phase) this.log.info(`${this.folder.name}: ${p.phase}${p.phase === 'read' ? ` ${p.total} files` : ''}`)
    this.progress = p
    this.progressed.fire(p)
  }

  /** Analyses the project once and watches it from then on. Tries again when the last attempt failed. */
  ready(): Promise<void> {
    this.started ??= this.begin().catch((e: unknown) => {
      this.started = undefined
      throw e
    })
    return this.started
  }

  private begin(): Promise<void> {
    if (!this.watching) this.watch()
    return this.refreshes.run(false)
  }

  /** Reads every file again. */
  async reanalyse(): Promise<void> {
    await this.ready()
    await this.refreshes.run(true)
  }

  async request<M extends WorkerMethod>(method: M, params: WorkerRequests[M]['params']): Promise<WorkerRequests[M]['result']> {
    await this.ready()
    return this.worker.request(method, params)
  }

  /** Path as used by the analysis, for a file inside the folder. */
  relative(uri: vscode.Uri): string {
    return relative(this.folder.uri.fsPath, uri.fsPath).split(sep).join('/')
  }

  /** Watches the disk, not the editor: agents and branch switches change files behind the editor's back. */
  private watch(): void {
    this.watching = true
    const quiet = new Debounce(QUIET_MS, () => {
      this.refreshes.run(false).catch((e: unknown) => this.log.error(e instanceof Error ? e : String(e)))
    })
    const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(this.folder, '**/*'))
    const seen = (kind: ChangeKind) => (uri: vscode.Uri) => {
      if (affectsMap(this.relative(uri), kind)) quiet.hit()
    }
    this.disposables.push(watcher, quiet, watcher.onDidCreate(seen('create')), watcher.onDidChange(seen('change')), watcher.onDidDelete(seen('delete')))
    const repository = repositoryOf(this.folder.uri.fsPath)
    const git = repository && gitFolderOf(repository)
    if (!git) return
    const moved = new Debounce(QUIET_MS, () => this.moved.fire())
    const head = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(git), GIT_FILES))
    this.disposables.push(head, moved, head.onDidCreate(() => moved.hit()), head.onDidChange(() => moved.hit()))
  }

  dispose(): void {
    for (const d of this.disposables) d.dispose()
    this.worker.dispose()
  }
}
