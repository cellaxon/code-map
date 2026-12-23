import { spawn } from 'node:child_process'
import * as vscode from 'vscode'
import type { Translate } from '../shared/messages'

/** Starts IntelliJ IDEA without a shell, so that nothing in a file name can become part of a command. */
function openInIdea(idea: string, file: string, line: number, t: Translate): void {
  const failed = (e: unknown): void => void vscode.window.showErrorMessage(t('ext.ideaFailed', { message: e instanceof Error ? e.message : String(e) }))
  try {
    spawn(idea, ['--line', String(line), file], { detached: true, stdio: 'ignore', shell: false }).on('error', failed).unref()
  } catch (e) {
    failed(e)
  }
}

/** Opens a file in the editor of the user's choice; inside VS Code, next to the column given. */
export async function openFile(uri: vscode.Uri, line: number, beside: vscode.ViewColumn | undefined, t: Translate): Promise<void> {
  const settings = vscode.workspace.getConfiguration('codemap')
  if (settings.get('openWith') === 'idea') {
    const idea = settings.get<string>('ideaPath', '').trim()
    if (!vscode.workspace.isTrusted) void vscode.window.showWarningMessage(t('ext.untrusted'))
    else if (!idea) void vscode.window.showWarningMessage(t('ext.ideaPath'))
    else return openInIdea(idea, uri.fsPath, line, t)
  }
  // A column that is already open next to the map, or a new one.
  const other = vscode.window.tabGroups.all.find((g) => g.viewColumn !== beside)
  const at = new vscode.Position(line - 1, 0)
  await vscode.window.showTextDocument(uri, { viewColumn: other?.viewColumn ?? vscode.ViewColumn.Beside, preview: true, preserveFocus: true, selection: new vscode.Range(at, at) })
}
