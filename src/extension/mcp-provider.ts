import { join } from 'node:path'
import * as vscode from 'vscode'
import type { Locale } from '../shared/messages'

/** Same as in package.json. */
const PROVIDER_ID = 'codemap'

/** Offers the MCP server to agents in VS Code, one for each project. */
export function registerMcpServers(projects: () => Promise<vscode.WorkspaceFolder[]>, changed: vscode.Event<void>, dist: string, version: string, locale: Locale): vscode.Disposable {
  return vscode.lm.registerMcpServerDefinitionProvider(PROVIDER_ID, {
    onDidChangeMcpServerDefinitions: changed,
    provideMcpServerDefinitions: async () => {
      if (!vscode.workspace.isTrusted) return []
      const folders = await projects()
      return folders.map(
        (f) =>
          new vscode.McpStdioServerDefinition(
            folders.length === 1 ? 'CELLAXON Code Map' : `CELLAXON Code Map (${f.name})`,
            process.execPath,
            [join(dist, 'mcp.cjs'), f.uri.fsPath],
            // On the desktop, execPath is VS Code itself, which acts as Node only when told to.
            { ELECTRON_RUN_AS_NODE: '1', CODEMAP_LANG: locale },
            version,
          ),
      )
    },
  })
}
