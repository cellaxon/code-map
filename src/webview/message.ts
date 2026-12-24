import { errorText, progressText, type Translate } from '../shared/messages'
import { h } from './dom'
import type { Host } from './host'

/** After this long without news, the page says so: large projects take long, but they keep moving. */
const QUIET_S = 5

/** Covers the page while there is nothing else to show. The page stays in the document: the graph needs its container. */
export class Message {
  private readonly box = h('div', { id: 'message', hidden: true })

  constructor(private readonly t: Translate) {
    document.body.append(this.box)
  }

  show(...content: Node[]): void {
    this.box.hidden = !content.length
    this.box.replaceChildren(...content)
  }

  hide(): void {
    this.show()
  }

  empty(): void {
    this.show(h('h1', {}, this.t('ui.empty')), h('p', {}, this.t('ui.emptyWhy')))
  }

  error(e: unknown): void {
    console.error(e instanceof Error ? e.stack : e)
    this.show(h('p', { className: 'warning', role: 'alert' }, this.t('ui.error', { message: errorText(this.t, e) })))
  }
}

/** Shows how far the first analysis is, until the function it returns is called. */
export function showProgress(host: Host, t: Translate, message: Message): () => void {
  const what = h('p', {}, t('ui.loading'))
  const bar = h('progress', { max: 1 })
  bar.setAttribute('aria-label', t('ui.loading'))
  const at = h('p', { className: 'muted small cut' })
  const time = h('p', { className: 'muted small' })
  const started = performance.now()
  let moved = started
  let running = true
  const tick = (): void => {
    const now = performance.now()
    const seconds = Math.floor((now - started) / 1000)
    const quiet = Math.floor((now - moved) / 1000)
    time.textContent = t(quiet >= QUIET_S ? 'progress.still' : 'progress.elapsed', { seconds, quiet })
  }
  const timer = setInterval(tick, 1000)
  tick()
  message.show(h('div', { className: 'progress' }, what, bar, at, time))
  host.onEvent((e) => {
    if (!running || e.event !== 'progress') return
    const { progress: p } = e
    moved = performance.now()
    what.textContent = progressText(t, p)
    at.textContent = at.title = 'at' in p ? p.at : ''
    // Only reading has a known end; the bar of the other phases just moves.
    if (p.phase === 'read') bar.value = p.done / p.total
    else bar.removeAttribute('value')
    tick()
  })
  return () => {
    running = false
    clearInterval(timer)
  }
}
