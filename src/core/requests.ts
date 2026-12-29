// Answers the map view's requests from an analysis. Used by the extension's worker and by the CLI.
import type { Analysis } from './analyze'
import { CodeMapError } from './errors'
import { checkGap, confirmRecord, uncheckGap } from './record-edits'
import { readSource, splitLines } from './source-files'
import type { Method, Requests, ViewMethod } from '../shared/protocol'

type Params = Partial<{ id: unknown; node: unknown; file: unknown; line: unknown; text: unknown; base: unknown; label: unknown; note: unknown }>
/** Opening files is up to the host, so it is not answered here. */
export type AnalysisMethod = Exclude<Method, 'open' | ViewMethod>

const LINES_BEFORE = 6
const LINES_AFTER = 34

/** Request parameters come from a web page and are not trusted: only analysed files may be named. */
export function knownFile(a: Analysis, params: Params): { file: string; line: number } {
  const file = String(params.file)
  if (!a.hasFile(file) && !a.summary.gaps.files.some((f) => f.file === file)) throw new CodeMapError('unknownFile', { file })
  return { file, line: Math.max(1, Math.trunc(Number(params.line)) || 1) }
}

export function answer(a: Analysis, method: AnalysisMethod, params: Params): Requests[AnalysisMethod]['result'] | Promise<Requests['impact']['result']> {
  switch (method) {
    case 'project':
      return a.summary
    case 'flow':
      return a.flow(String(params.id))
    case 'reach':
      return a.reach(String(params.node))
    case 'table':
      return a.table(String(params.id))
    case 'sql':
      return a.sql(String(params.node))
    case 'find':
      return a.find(String(params.text))
    case 'impact':
      return a.impact(String(params.base ?? ''))
    case 'confirm':
      confirmRecord(a, String(params.id))
      return null
    case 'check':
      checkGap(a, { ...knownFile(a, params), note: String(params.note ?? ''), ...(params.label === undefined || params.label === null ? {} : { label: String(params.label) }) })
      return null
    case 'uncheck':
      uncheckGap(a, String(params.id))
      return null
    case 'source': {
      const { file, line } = knownFile(a, params)
      const lines = splitLines(readSource(a.root, file).text)
      const from = Math.max(1, line - LINES_BEFORE)
      return { from, lines: lines.slice(from - 1, line + LINES_AFTER) }
    }
  }
}
