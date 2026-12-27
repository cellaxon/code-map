// The page of the side bar view: the list, whose picks are shown in the map tab.
import { errorText, toLocale, translator } from '../shared/messages'
import type { ShowTarget } from '../shared/protocol'
import { h } from './dom'
import { connect } from './host'
import { ListView, type ListState } from './list'
import { Pages } from './pages'
import { Message, showProgress } from './message'

const host = connect()
const t = translator(toLocale(document.documentElement.lang))
const message = new Message(t)
const app = document.getElementById('app') as HTMLDivElement
const pages = new Pages(host, t, app)
document.body.classList.add('sidebar')

const problem = h('div', { id: 'problem', className: 'warning', hidden: true })
problem.setAttribute('role', 'alert')
const report = (e: unknown): void => {
  problem.textContent = t('ui.error', { message: errorText(t, e) })
  problem.hidden = false
}
const run = (work: Promise<unknown>): void => {
  problem.hidden = true
  void work.catch(report)
}
const show = (target: ShowTarget): Promise<null> => host.request('show', { target })

const list = new ListView({
  host,
  t,
  saved: (host.loadState() ?? {}) as ListState,
  onEndpoint: (id, at) => {
    list.mark(id)
    run(show({ endpoint: id, ...at }))
  },
  onCode: (code, marks) => run(show({ code, ...(marks ? { marks } : {}) })),
  // One after the other: the file opens beside the map.
  onRecord: (r) => run(show({ record: r.id }).then(() => host.request('open', { file: r.file, line: r.line }))),
  onFill: () => run(host.request('fill', {})),
  onOpen: (file, line) => run(host.request('open', { file, line })),
  onRecorded: () => {
    problem.hidden = true
    return reload()
  },
  onChange: () => host.saveState(list.state),
  onError: report,
})

/** Follows the cursor of the editor. */
const method = h('button', { id: 'method', hidden: true, onclick: () => run(host.request('method', {})) })
list.element.querySelector('header')?.after(method)
function showMethod(m: { label: string; handles: number; reach: number } | undefined): void {
  method.hidden = !m
  if (!m) return
  method.disabled = !m.handles && !m.reach
  method.title = m.label
  const what = m.handles ? t('ui.methodPath') : m.reach ? t('ui.methodReach', { count: m.reach }) : t('ui.methodNone')
  method.replaceChildren(h('span', { className: 'muted small' }, t('ui.method')), h('span', { className: 'cut' }, m.label), h('span', { className: 'what small' }, what))
}
app.append(problem, list.element)

async function reload(): Promise<void> {
  const project = await host.request('project', {})
  if (!project.endpoints.length) return message.empty()
  message.hide()
  await list.show(project)
}

host.onEvent((e) => {
  if (e.event === 'changed') run(reload())
  else if (e.event === 'repository') list.compareAgain()
  else if (e.event === 'current') list.mark(e.endpoint)
  else if (e.event === 'method') showMethod(e.method)
  else if (e.event === 'page') run(pages.open(e.page))
  else if (e.event === 'search') {
    pages.close()
    list.focusSearch()
  }
})
const stopProgress = showProgress(host, t, message)
reload()
  .finally(stopProgress)
  .catch((e: unknown) => message.error(e))
