import { join } from 'node:path'
import * as vscode from 'vscode'
import type { Locale } from '../shared/messages'

/** Same as in package.json. */
const PROVIDER_ID = 'codemap'

/** How to start the MCP server of a project. On the desktop, execPath is VS Code itself, which acts as Node only when told to. */
export const mcpServer = (dist: string, root: string, locale: Locale): { command: string; args: string[]; env: Record<string, string> } => ({
  command: process.execPath,
  args: [join(dist, 'mcp.cjs'), root],
  env: { ELECTRON_RUN_AS_NODE: '1', CODEMAP_LANG: locale },
})

/** Offers the MCP server to agents in VS Code, one for each project. */
export function registerMcpServers(projects: () => Promise<vscode.WorkspaceFolder[]>, changed: vscode.Event<void>, dist: string, version: string, locale: Locale): vscode.Disposable {
  return vscode.lm.registerMcpServerDefinitionProvider(PROVIDER_ID, {
    onDidChangeMcpServerDefinitions: changed,
    provideMcpServerDefinitions: async () => {
      if (!vscode.workspace.isTrusted) return []
      const folders = await projects()
      return folders.map((f) => {
        const { command, args, env } = mcpServer(dist, f.uri.fsPath, locale)
        return new vscode.McpStdioServerDefinition(folders.length === 1 ? 'CELLAXON Code Map' : `CELLAXON Code Map (${f.name})`, command, args, env, version)
      })
    },
  })
}
