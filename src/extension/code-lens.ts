import * as vscode from 'vscode'
import type { MethodLine } from '../core/types'
import type { Project } from './project'

/** Same as in package.json. */
const SETTING = 'codemap.codeLens'

/** A link to the map above each method that handles an API, a schedule or a message. */
export class MapLinks implements vscode.CodeLensProvider {
  private readonly changed = new vscode.EventEmitter<void>()
  readonly onDidChangeCodeLenses = this.changed.event

  constructor(
    /** The project of a file, if it has been analysed: opening a file must not start that. */
    private readonly projectOf: (uri: vscode.Uri) => Project | undefined,
    private readonly title: string,
    private readonly command: string,
  ) {}

  refresh(): void {
    this.changed.fire()
  }

  affectedBy(e: vscode.ConfigurationChangeEvent): boolean {
    return e.affectsConfiguration(SETTING)
  }

  async provideCodeLenses(document: vscode.TextDocument): Promise<vscode.CodeLens[]> {
    const project = this.projectOf(document.uri)
    if (!project || !vscode.workspace.getConfiguration('codemap', document.uri).get<boolean>('codeLens', true)) return []
    const file = project.relative(document.uri)
    const methods = await project.request('entryMethods', { file })
    return methods.flatMap((m) => {
      const moved = nameLine(document, m) - m.line
      const line = m.start + moved - 1
      if (Number.isNaN(moved) || line < 0 || line >= document.lineCount) return []
      return new vscode.CodeLens(new vscode.Range(line, 0, line, 0), { title: `$(type-hierarchy) ${this.title}`, command: this.command, arguments: [document.uri, m.line] })
    })
  }
}

/** The analysis knows the file as it was saved. While it is edited, the line with the name that is closest is the one. */
function nameLine(document: vscode.TextDocument, { name, line }: MethodLine): number {
  const isIt = (n: number): boolean => n >= 1 && n <= document.lineCount && new RegExp(`\\b${name.replace(/\$/g, '\\$')}\\s*\\(`).test(document.lineAt(n - 1).text)
  for (let distance = 0; distance < document.lineCount; distance++) {
    if (isIt(line - distance)) return line - distance
    if (isIt(line + distance)) return line + distance
    if (!document.isDirty && distance > 1) break
  }
  return Number.NaN
}
