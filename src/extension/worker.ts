// Analyses one project away from the extension host, which must stay responsive.
import { join } from 'node:path'
import { parentPort, workerData } from 'node:worker_threads'
import { analyze, type Analysis, type FileCache } from '../core/analyze'
import { answer, knownFile } from '../core/requests'
import { openGaps } from '../core/types'
import { errorText, toLocale, translator } from '../shared/messages'
import type { Overview, WorkerData, WorkerProgress, WorkerRequest, WorkerRequests } from './worker-protocol'

const { root, wasmDir, locale } = workerData as WorkerData
const t = translator(toLocale(locale))
const cache: FileCache = new Map()
let analysis: Analysis | undefined

/** One analysis at a time, so that an older one cannot replace a newer one. */
let last: Promise<unknown> = Promise.resolve()
function refresh(full: boolean): Promise<Overview> {
  const run = last.then(() => update(full))
  last = run.catch(() => undefined)
  return run
}

async function update(full: boolean): Promise<Overview> {
  if (full) cache.clear()
  analysis = await analyze(root, { wasmDir, threads: { script: join(wasmDir, 'reader.cjs') }, cache, onProgress: (progress) => parentPort?.postMessage({ progress } satisfies WorkerProgress) })
  const { endpoints, gaps } = analysis.summary
  return { endpoints: endpoints.length, gaps: openGaps(gaps) }
}

async function handle({ method, params }: WorkerRequest): Promise<WorkerRequests[keyof WorkerRequests]['result']> {
  if (method === 'refresh') return refresh((params as { full: boolean }).full)
  if (!analysis) await refresh(false)
  const isChange = method === 'confirm' || method === 'check' || method === 'uncheck'
  // What is about to be changed may have been changed a moment ago.
  if (isChange) await last
  const a = analysis as unknown as Analysis
  if (method === 'locate') return knownFile(a, params)
  if (method === 'methodAt') {
    const { file, line } = params as { file: string; line: number }
    return a.methodAt(file, line)
  }
  if (method === 'entryMethods') return a.entryMethods((params as { file: string }).file)
  const result = await answer(a, method, params)
  // The view asks for the map right after changing a record.
  if (isChange) await refresh(false)
  return result
}

parentPort?.on('message', (request: WorkerRequest) => {
  handle(request).then(
    (result) => parentPort?.postMessage({ id: request.id, result }),
    (e: unknown) => parentPort?.postMessage({ id: request.id, error: errorText(t, e) }),
  )
})
