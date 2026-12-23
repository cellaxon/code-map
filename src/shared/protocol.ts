// Messages between the map view and whatever hosts it: the extension, or the CLI's local server.
import type { EndpointRef, Flow, FoundCode, Progress, ProjectSummary } from '../core/types'

export interface SourceExcerpt {
  /** Line number of the first line. */
  from: number
  lines: string[]
}

export interface Requests {
  project: { params: Record<string, never>; result: ProjectSummary }
  flow: { params: { id: string }; result: Flow }
  reach: { params: { node: string }; result: EndpointRef[] }
  find: { params: { text: string }; result: FoundCode }
  open: { params: { file: string; line: number }; result: null }
  confirm: { params: { id: string }; result: null }
  /** Only a host with `preview` answers this. */
  source: { params: { file: string; line: number }; result: SourceExcerpt }
}
export type Method = keyof Requests
export const METHODS: readonly Method[] = ['project', 'flow', 'reach', 'find', 'open', 'confirm', 'source']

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
  /** Show this endpoint, and optionally select one node of its path. */
  | { event: 'show'; endpoint: string; node?: string }
