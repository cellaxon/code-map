import type { HostEvent, Layout, Method, RequestMessage, Requests, ResponseMessage } from '../shared/protocol'

/** Whatever shows the map view: VS Code, or the local server of the CLI. */
export interface Host {
  /** The host cannot open files next to the map, so the view shows the code itself. */
  readonly preview: boolean
  request<M extends Method>(method: M, params: Requests[M]['params']): Promise<Requests[M]['result']>
  onEvent(listener: (e: HostEvent) => void): void
  loadState(): unknown
  saveState(state: unknown): void
  /** Unlike the state, the layout is the same for every map. */
  loadLayout(): Layout
  saveLayout(layout: Layout): void
}

const layoutOf = (dock: unknown, closed: unknown): Layout => ({ dock: dock === 'bottom' ? 'bottom' : 'right', closed: closed === true })

interface VsCodeApi {
  postMessage(message: RequestMessage): void
  getState(): unknown
  setState(state: unknown): void
}
declare function acquireVsCodeApi(): VsCodeApi

function vsCodeHost(api: VsCodeApi): Host {
  const waiting = new Map<number, { done: (value: never) => void; fail: (e: Error) => void }>()
  const listeners: ((e: HostEvent) => void)[] = []
  let next = 1
  addEventListener('message', (m: MessageEvent<ResponseMessage | HostEvent>) => {
    const { data } = m
    if ('event' in data) return listeners.forEach((l) => l(data))
    const w = waiting.get(data.id)
    waiting.delete(data.id)
    if ('error' in data) w?.fail(new Error(data.error))
    else w?.done(data.result as never)
  })
  const request: Host['request'] = (method, params) =>
    new Promise((done, fail) => {
      const id = next++
      waiting.set(id, { done, fail })
      api.postMessage({ id, method, params })
    })
  return {
    preview: false,
    request,
    onEvent: (l) => void listeners.push(l),
    loadState: () => api.getState(),
    saveState: (s) => api.setState(s),
    loadLayout: () => layoutOf(document.body.dataset.dock, document.body.dataset.closed === 'true'),
    saveLayout: (l) => void request('layout', l),
  }
}

function serverHost(): Host {
  const KEY = 'codemap'
  const LAYOUT = 'codemap.layout'
  return {
    preview: true,
    request: async (method, params) => {
      const response = await fetch(`/api/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(params) })
      const body = (await response.json()) as { result: never } | { error: string }
      if ('error' in body) throw new Error(body.error)
      return body.result
    },
    // No push channel: look again when the user comes back from the editor.
    onEvent: (l) => addEventListener('focus', () => l({ event: 'changed' })),
    loadState: () => JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as unknown,
    saveState: (s) => sessionStorage.setItem(KEY, JSON.stringify(s)),
    loadLayout: () => {
      const { dock, closed } = (JSON.parse(localStorage.getItem(LAYOUT) ?? 'null') ?? {}) as Partial<Layout>
      return layoutOf(dock, closed)
    },
    saveLayout: (l) => localStorage.setItem(LAYOUT, JSON.stringify(l)),
  }
}

export const connect = (): Host => (typeof acquireVsCodeApi === 'function' ? vsCodeHost(acquireVsCodeApi()) : serverHost())
