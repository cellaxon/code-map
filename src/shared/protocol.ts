// Messages between the map view and whatever hosts it: the extension, or the CLI's local server.
import type { EndpointRef, Flow, FoundCode, Impact, Marks, Progress, ProjectSummary, SqlText, TableInfo } from '../core/types'
import type { Layout } from './layout'

export interface SourceExcerpt {
  /** Line number of the first line. */
  from: number
  lines: string[]
}

export type ShowTarget =
  /** An endpoint, optionally with one node of its path selected and changed code marked. */
  | { endpoint: string; node?: string; marks?: Marks }
  /** A class, mapper, statement or type found by name. */
  | { code: FoundCode['items'][number]; marks?: Marks }
  /** What an agent or a person added, by its ID. */
  | { record: string }

export interface SettingsInfo {
  version: string
  /** Folder of the project. */
  project: string
  /** File that holds what agents and people add. */
  records: string
  recordsExist: boolean
  /** Folder of the Git repository that tracks the file. */
  repository?: string
  trusted: boolean
  openWith: 'vscode' | 'idea'
  ideaPath: string
}

export interface Requests {
  project: { params: Record<string, never>; result: ProjectSummary }
  flow: { params: { id: string }; result: Flow }
  reach: { params: { node: string }; result: EndpointRef[] }
  /** Who reads and writes a table, by its node ID; null when it is gone. */
  table: { params: { id: string }; result: TableInfo | null }
  /** The SQL that a node runs, as the code has it; empty where there is none. */
  sql: { params: { node: string }; result: SqlText[] }
  /** What changed code affects, compared with a branch or, without one, with the last commit. */
  impact: { params: { base: string }; result: Impact }
  find: { params: { text: string }; result: FoundCode }
  open: { params: { file: string; line: number }; result: null }
  confirm: { params: { id: string }; result: null }
  /** Notes that a gap needs nothing: an uncertain connection by its label, or without one an entry point candidate. */
  check: { params: { file: string; line: number; label?: string; note: string }; result: null }
  /** Takes that back. */
  uncheck: { params: { id: string }; result: null }
  /** Shows something in the map tab, which is opened if need be. The next eight are for the views of VS Code only. */
  show: { params: { target: ShowTarget }; result: null }
  /** The map tab tells which path it shows, so that the list can mark it. */
  shown: { params: { endpoint: string }; result: null }
  /** Brings up the list in the side bar, ready to search. */
  list: { params: Record<string, never>; result: null }
  /** Lets the user choose an agent that fills gaps. */
  fill: { params: Record<string, never>; result: null }
  /** Shows the method at the cursor of the editor. */
  method: { params: Record<string, never>; result: null }
  /** Changes what `set` holds, if anything, and tells the state afterwards. */
  settings: { params: { set?: Partial<Pick<SettingsInfo, 'openWith' | 'ideaPath'>> }; result: SettingsInfo }
  /** Opens the file with the records, or the settings of VS Code. */
  reveal: { params: { what: 'records' | 'settings' }; result: null }
  /** Remembers the layout for the next map. */
  layout: { params: Layout; result: null }
  /** Only a host with `preview` answers this. */
  source: { params: { file: string; line: number }; result: SourceExcerpt }
}
export type Method = keyof Requests
/** Requests with which the views of VS Code reach each other. */
export const VIEW_METHODS = ['show', 'shown', 'list', 'fill', 'method', 'settings', 'reveal', 'layout'] as const satisfies Method[]
export type ViewMethod = (typeof VIEW_METHODS)[number]
/** Requests about the project, which every host answers. */
export const METHODS: readonly Exclude<Method, ViewMethod>[] = ['project', 'flow', 'reach', 'table', 'sql', 'impact', 'find', 'open', 'confirm', 'check', 'uncheck', 'source']

export interface RequestMessage {
  id: number
  method: Method
  params: unknown
}
export type ResponseMessage = { id: number; result: unknown } | { id: number; error: string }

export type HostEvent =
  /** Sent only until the first answer to `project`. */
  | { event: 'progress'; progress: Progress }
  /** The map was recomputed. */
  | { event: 'changed' }
  /** Something was committed, or another branch is checked out. */
  | { event: 'repository' }
  | { event: 'show'; target: ShowTarget }
  /** The map tab now shows this endpoint; without one, it was closed. */
  | { event: 'current'; endpoint?: string }
  /** The method at the cursor of the editor, if it was analysed, and how many endpoints it handles and is part of. */
  | { event: 'method'; method?: { label: string; handles: number; reach: number } }
  | { event: 'page'; page: 'help' | 'settings' }
  /** Put the cursor into the search box of the list. */
  | { event: 'search' }
