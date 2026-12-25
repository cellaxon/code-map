import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import * as vscode from 'vscode'
import { STORE_FILE } from '../core/records'
import type { Requests, SettingsInfo } from '../shared/protocol'

const recordsOf = (root: string): string => join(root, ...STORE_FILE.split('/'))

/** The nearest folder with a .git: a folder, or a file in a submodule or worktree. */
export function repositoryOf(folder: string): string | undefined {
  for (let dir = folder; ; dir = dirname(dir)) {
    if (existsSync(join(dir, '.git'))) return dir
    if (dirname(dir) === dir) return undefined
  }
}

/** Where Git keeps the state of a repository. In a submodule or worktree, .git is a file that names it. */
export function gitFolderOf(repository: string): string | undefined {
  const git = join(repository, '.git')
  try {
    if (statSync(git).isDirectory()) return git
    const named = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(git, 'utf8'))?.[1]
    return named && resolve(repository, named)
  } catch {
    return undefined
  }
}

export async function settings(root: string, version: string, set: Requests['settings']['params']['set']): Promise<SettingsInfo> {
  const config = vscode.workspace.getConfiguration('codemap')
  if (set?.openWith === 'vscode' || set?.openWith === 'idea') await config.update('openWith', set.openWith, vscode.ConfigurationTarget.Global)
  if (typeof set?.ideaPath === 'string') await config.update('ideaPath', set.ideaPath, vscode.ConfigurationTarget.Global)
  const now = vscode.workspace.getConfiguration('codemap')
  const repository = repositoryOf(root)
  const records = recordsOf(root)
  return {
    version,
    project: root,
    records,
    recordsExist: existsSync(records),
    ...(repository ? { repository } : {}),
    trusted: vscode.workspace.isTrusted,
    openWith: now.get('openWith') === 'idea' ? 'idea' : 'vscode',
    ideaPath: now.get<string>('ideaPath', ''),
  }
}

export async function reveal(root: string, what: Requests['reveal']['params']['what'], extensionId: string): Promise<void> {
  if (what === 'settings') await vscode.commands.executeCommand('workbench.action.openSettings', `@ext:${extensionId}`)
  else await vscode.window.showTextDocument(vscode.Uri.file(recordsOf(root)))
}
