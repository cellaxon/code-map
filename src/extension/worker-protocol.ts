// Messages between the extension host and the worker that holds the map of one project.
import type { AnalysisMethod } from '../core/requests'
import type { MethodHit, MethodLine, Progress } from '../core/types'
import type { Requests } from '../shared/protocol'

export interface WorkerData {
  root: string
  wasmDir: string
  locale: string
}

/** What the status bar needs to know. */
export interface Overview {
  endpoints: number
  gaps: number
}

export interface WorkerRequests extends Pick<Requests, AnalysisMethod> {
  /** Looks for changes; with `full`, reads every file again. */
  refresh: { params: { full: boolean }; result: Overview }
  methodAt: { params: { file: string; line: number }; result: MethodHit | null }
  /** The methods of a file that get a link to the map. */
  entryMethods: { params: { file: string }; result: MethodLine[] }
  /** Checks that a file named by the map view is one that was analysed. */
  locate: { params: { file: string; line: number }; result: { file: string; line: number } }
}
/** Sent without being asked while an analysis runs. */
export interface WorkerProgress {
  progress: Progress
}
export type WorkerMethod = keyof WorkerRequests

export interface WorkerRequest {
  id: number
  method: WorkerMethod
  params: never
}
