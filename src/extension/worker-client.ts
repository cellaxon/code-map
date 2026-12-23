import { Worker } from 'node:worker_threads'
import type { Progress } from '../core/types'
import type { WorkerData, WorkerMethod, WorkerProgress, WorkerRequests } from './worker-protocol'

/** Talks to the worker. One that died is replaced at the next request. */
export class WorkerClient {
  private worker?: Worker
  private readonly waiting = new Map<number, { done: (value: never) => void; fail: (e: Error) => void }>()
  private next = 1

  constructor(
    private readonly script: string,
    private readonly data: WorkerData,
    private readonly onProgress: (p: Progress) => void,
  ) {}

  request<M extends WorkerMethod>(method: M, params: WorkerRequests[M]['params']): Promise<WorkerRequests[M]['result']> {
    this.worker ??= this.start()
    const { worker } = this
    return new Promise((done, fail) => {
      const id = this.next++
      this.waiting.set(id, { done, fail })
      worker.postMessage({ id, method, params })
    })
  }

  private start(): Worker {
    const worker = new Worker(this.script, { workerData: this.data })
    let failure = new Error('the analysis stopped')
    worker.on('message', (m: { id: number; result: never } | { id: number; error: string } | WorkerProgress) => {
      if ('progress' in m) return this.onProgress(m.progress)
      const w = this.waiting.get(m.id)
      this.waiting.delete(m.id)
      if ('error' in m) w?.fail(new Error(m.error))
      else w?.done(m.result)
    })
    worker.on('error', (e: unknown) => {
      failure = e instanceof Error ? e : new Error(String(e))
    })
    worker.on('exit', () => {
      if (this.worker === worker) this.worker = undefined
      const all = [...this.waiting.values()]
      this.waiting.clear()
      for (const w of all) w.fail(failure)
    })
    return worker
  }

  dispose(): void {
    void this.worker?.terminate()
  }
}
