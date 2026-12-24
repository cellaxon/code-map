// Starts an agent that fills in what the analysis could not follow.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import * as vscode from 'vscode'
import type { Locale, Translate } from '../shared/messages'
import { CMD, NOT_FROM_HERE } from '../shared/windows'
import { mcpServer } from './mcp-provider'

const SERVER = 'code-map'
/** All but removing records: that stays a question to the user. */
const ALLOWED = ['list_endpoints', 'trace_endpoint', 'find_usages', 'list_gaps', 'add_entry_point', 'add_link'].map((tool) => `mcp__${SERVER}__${tool}`)

function findProgram(name: string): string | undefined {
  const names = process.platform === 'win32' ? [`${name}.exe`, `${name}.cmd`] : [name]
  const folders = (process.env.PATH ?? '').split(delimiter).filter(Boolean)
  return folders.flatMap((f) => names.map((n) => join(f, n))).find((file) => existsSync(file))
}

export interface FillContext {
  dist: string
  /** Folder for the file that tells the agent how to reach the map. */
  storage: string
  locale: Locale
  t: Translate
}

/** `prompt` has no characters that are special to cmd.exe, which runs programs installed as .cmd files. */
export function claudeTerminal(program: string, root: string, { dist, storage, locale, t }: FillContext): vscode.TerminalOptions {
  const config = join(storage, `mcp-${createHash('sha256').update(root).digest('hex').slice(0, 12)}.json`)
  mkdirSync(storage, { recursive: true })
  writeFileSync(config, JSON.stringify({ mcpServers: { [SERVER]: mcpServer(dist, root, locale) } }))
  const args = [t('fill.prompt'), '--mcp-config', config, '--allowedTools', ALLOWED.join(',')]
  const script = program.endsWith('.cmd')
  return {
    name: 'Code Map: Claude Code',
    cwd: root,
    shellPath: script ? CMD : program,
    ...(script ? { env: NOT_FROM_HERE } : {}),
    // By its name, not its path: cmd.exe would strip the quotes around a path at the start.
    shellArgs: script ? ['/d', '/c', 'claude', ...args] : args,
  }
}

export async function fillGaps(root: string, context: FillContext): Promise<void> {
  const { t } = context
  if (!vscode.workspace.isTrusted) return void vscode.window.showWarningMessage(t('fill.untrusted'))
  const claude = findProgram('claude')
  const choices = [
    ...(claude ? [{ label: `$(terminal) ${t('fill.claude')}`, detail: t('fill.claudeHint'), run: () => vscode.window.createTerminal(claudeTerminal(claude, root, context)).show() }] : []),
    { label: `$(comment-discussion) ${t('fill.chat')}`, detail: t('fill.chatHint'), run: () => vscode.commands.executeCommand('workbench.action.chat.open', { query: t('fill.prompt'), mode: 'agent' }) },
    {
      label: `$(copy) ${t('fill.copy')}`,
      detail: t('fill.copyHint'),
      run: async () => {
        await vscode.env.clipboard.writeText(t('fill.prompt'))
        void vscode.window.showInformationMessage(t('fill.copied'))
      },
    },
  ]
  const picked = await vscode.window.showQuickPick(choices, { title: t('fill.title') })
  await picked?.run()
}
