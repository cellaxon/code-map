import { openGaps, type EndpointInfo, type EndpointRef, type Flow, type FlowEdge, type FlowNode, type ProjectSummary, type RecordInfo, type TypeRef } from '../core/types'
import { errorText, toLocale, translator } from '../shared/messages'
import { h } from './dom'
import { describe, GraphView, type Direction, type View } from './graph'
import { connect } from './host'
import './style.css'

interface State {
  /** Tells the extension which folder a restored tab belongs to. */
  project?: string
  endpoint?: string
  filter?: string
  direction?: Direction
  view?: View
}

const host = connect()
const t = translator(toLocale(document.documentElement.lang))
const saved = (host.loadState() ?? {}) as State
const app = document.getElementById('app') as HTMLDivElement
if (host.preview) document.body.classList.add('standalone')

let project: ProjectSummary
let current = saved.endpoint
let selected: string | undefined
let showingGaps = false
const flows = new Map<string, Promise<Flow>>()

// --- page ----------------------------------------------------------------------------------------------

const stats = h('div', { className: 'muted small' })
const gapsButton = h('button', { className: 'small', onclick: () => showGaps(!showingGaps) })
const problem = h('div', { className: 'warning small', hidden: true })
const filter = h('input', { id: 'filter', type: 'search', placeholder: t('ui.filter'), value: saved.filter ?? '', oninput: () => (showGaps(false), save()) })
filter.setAttribute('aria-label', t('ui.filter'))
const list = h('div', { id: 'list' })
const heading = h('h2', { className: 'break' }, t('ui.pick'))
const graphBox = h('div', { id: 'graph' })
const detail = h('section', { id: 'detail' }, h('div', { className: 'muted' }, t('ui.hint')))
const swatch = (kind: string, text: string): HTMLElement => h('span', { className: `swatch ${kind}` }, text)
const legend = h(
  'div',
  { className: 'legend small muted' },
  swatch('controller', t('kind.controller')),
  swatch('service', t('ui.legend.service')),
  swatch('data', t('ui.legend.data')),
  swatch('sql', t('ui.legend.sql')),
  swatch('dto', t('ui.legend.dto')),
  h('span', {}, t('ui.legend.uncertain')),
  h('span', {}, t('ui.legend.added')),
)
const tools = h(
  'div',
  { id: 'tools' },
  h('button', { className: 'plain', onclick: () => graph.fit() }, t('ui.fit')),
  h('button', { className: 'plain', onclick: () => (graph.turn(), save()) }, t('ui.direction')),
)
app.append(
  h('aside', { id: 'side' }, h('header', {}, h('h1', {}, t('ui.title')), stats, gapsButton, problem, filter), list),
  h('main', { id: 'main' }, h('div', { id: 'title' }, heading, legend, tools), graphBox),
  detail,
)

const graph = new GraphView({ container: graphBox, t, onNode: (n) => run(pick(n)), onEdge: showEdge, onViewChange: () => save() })

/** Covers the page; the graph needs its container to stay in the document. */
const message = h('div', { id: 'message' })
document.body.append(message)
const showMessage = (...content: (Node | string)[]): void => {
  message.hidden = !content.length
  message.replaceChildren(...content)
}
const report = (e: unknown): void => {
  detail.replaceChildren(h('div', { className: 'warning', role: 'alert' }, t('ui.error', { message: errorText(t, e) })))
}
/** Event handlers start asynchronous work; its errors are shown instead of being lost. */
const run = (work: Promise<unknown>): void => void work.catch(report)

/** Nothing is saved until the first endpoint is shown, or it would overwrite what is to be restored. */
let settled = false
const save = (): void => {
  if (settled) host.saveState({ project: project.name, endpoint: current, filter: filter.value, direction: graph.direction, view: graph.view() } satisfies State)
}

// --- list ------------------------------------------------------------------------------------------------

const httpTag = (http: string): HTMLElement => h('span', { className: `http ${/^[A-Z]+$/.test(http) ? http : ''}` }, http)

function endpointRow(e: EndpointInfo): HTMLElement {
  const flags = h(
    'span',
    { className: 'flags' },
    e.writes && h('span', { className: 'flag write' }, t('op.write')),
    e.uncertain && h('span', { className: 'flag' }, t('uncertain')),
    e.source && h('span', { className: 'flag added' }, t(e.stale ? 'stale' : e.confirmed ? 'confirmed' : 'added')),
  )
  const row = h('button', { className: 'row', title: e.handler, onclick: () => run(showEndpoint(e.id)) }, httpTag(e.http), h('span', { className: 'break' }, e.path), flags)
  row.dataset.id = e.id
  row.setAttribute('aria-current', String(e.id === current))
  // Start loading as soon as the pointer rests on a row.
  row.addEventListener('mouseenter', () => void loadFlow(e.id).catch(() => undefined))
  return row
}

function renderEndpoints(): void {
  const f = filter.value.toLowerCase()
  const rows = project.endpoints.filter((e) => `${e.http} ${e.path} ${e.handler}`.toLowerCase().includes(f)).map(endpointRow)
  list.replaceChildren(...(rows.length ? rows : [h('div', { className: 'empty' }, t('ui.noMatch'))]))
}

function gapItem(label: string, sub: string, file: string, line: number): HTMLElement {
  return h('button', { className: 'item', title: `${file}:${line}`, onclick: () => run(openAt(file, line)) }, h('div', { className: 'break' }, label), h('div', { className: 'muted small break' }, sub))
}

function renderGapList(): void {
  const g = project.gaps
  const group = (title: string, items: HTMLElement[], hint = ''): Node[] =>
    items.length ? [h('div', { className: 'group' }, h('h3', {}, `${title} ${items.length}`), hint && h('div', { className: 'muted small' }, hint)), ...items] : []
  const records = [...g.broken, ...g.stale].flatMap((id) => project.annotations.find((r) => r.id === id) ?? [])
  list.replaceChildren(
    ...group(t('gaps.candidates'), g.entryCandidates.map((c) => gapItem(shortMethod(c.id), [...c.annotations, `→ ${c.reaches.join(', ')}`].join(' '), c.file, c.line)), t('gaps.candidatesHint')),
    ...group(t('gaps.uncertain'), g.uncertain.map((u) => gapItem(u.label, [t(`note.${u.note}`), u.detail].filter(Boolean).join(' · '), u.file, u.line))),
    ...group(t('gaps.records'), records.map((r) => {
      const item = gapItem(recordTitle(r), t(r.status === 'broken' ? 'broken' : 'stale'), r.file, r.line)
      item.addEventListener('click', () => detail.replaceChildren(recordBox(r)))
      return item
    })),
    ...group(t('gaps.files'), g.files.map((f) => gapItem(f.file, t(`file.${f.reason}`), f.file, f.line ?? 1))),
    ...group(t('gaps.unused'), g.unusedStatements.map((u) => gapItem(u.statement, `${u.file}:${u.line}`, u.file, u.line))),
  )
}

function showGaps(show: boolean): void {
  showingGaps = show
  gapsButton.setAttribute('aria-pressed', String(show))
  if (show) renderGapList()
  else renderEndpoints()
}

function renderSide(): void {
  const { stats: s, gaps: g } = project
  stats.textContent = `${project.name} · ${t('ui.stats', { endpoints: s.endpoints, classes: s.javaClasses, mappers: s.mapperXml })}`
  const open = openGaps(g)
  gapsButton.className = `small ${open ? 'warning' : 'good'}`
  gapsButton.textContent = open
    ? `${t('gaps.count', { count: open })} (${t('gaps.detail', { candidates: g.entryCandidates.length, uncertain: g.uncertain.length, records: g.broken.length + g.stale.length, files: g.files.length })})`
    : t('gaps.none')
  problem.hidden = !project.storeProblem
  problem.textContent = project.storeProblem ? t(`store.${project.storeProblem}`) : ''
  showGaps(showingGaps)
}

// --- graph -------------------------------------------------------------------------------------------------

function loadFlow(id: string): Promise<Flow> {
  let flow = flows.get(id)
  if (!flow) {
    flows.set(id, (flow = host.request('flow', { id })))
    flow.catch(() => flows.delete(id))
  }
  return flow
}

async function showEndpoint(id: string, options: { node?: string; view?: View } = {}): Promise<void> {
  const endpoint = project.endpoints.find((e) => e.id === id)
  if (!endpoint) return
  current = id
  for (const row of list.querySelectorAll<HTMLElement>('.row')) row.setAttribute('aria-current', String(row.dataset.id === id))
  const flow = await loadFlow(id)
  if (current !== id) return // a newer selection overtook this one
  heading.replaceChildren(httpTag(endpoint.http), ` ${endpoint.path}`)
  graph.show(id, flow, options.view)
  const node = flow.nodes.find((n) => n.id === options.node) ?? flow.nodes.find((n) => n.kind === 'controller') ?? flow.nodes[0]
  if (node) {
    graph.select(node.id)
    await showNode(node)
  }
  settled = true
  save()
}

// --- details -----------------------------------------------------------------------------------------------

const lastPart = (s: string): string => s.slice(s.lastIndexOf('.') + 1)
/** "a.b.C#run(String)" as "C.run(String)". */
const shortMethod = (id: string): string => `${lastPart(id.split('#')[0] ?? '')}.${id.split('#')[1] ?? ''}`
const recordTitle = (r: RecordInfo): string =>
  r.type === 'entry' ? t('ui.entry', { name: r.name ?? '' }) : t('ui.link', { from: shortMethod(r.from ?? ''), to: shortMethod(r.to ?? '') })

/** What was added on top of the static analysis, by whom, and on what grounds. */
function recordBox(r: RecordInfo): HTMLElement {
  const agreed = r.confirmed && r.status === 'ok'
  return h(
    'div',
    { className: 'record small' },
    h('b', {}, t('ui.added')),
    h('div', { className: 'break' }, recordTitle(r)),
    h('div', { className: 'muted' }, t('ui.addedBy', { who: t(r.addedBy === 'agent' ? 'ui.agent' : 'ui.human'), date: r.addedAt })),
    r.status !== 'ok' && h('div', { className: 'warning' }, `${t(r.status)}. ${t('ui.staleHint')}`),
    h('div', { className: 'break' }, `${t('ui.evidence')}: `, h('button', { className: 'break', onclick: () => run(openAt(r.file, r.line)) }, `${r.file}:${r.line}`)),
    r.snippet && h('code', { className: 'break' }, r.snippet),
    r.note && h('div', { className: 'break' }, r.note),
    agreed
      ? h('div', { className: 'muted' }, t('ui.confirmedOn', { date: r.confirmedAt ?? '' }))
      : r.status !== 'broken' && h('button', { className: 'action', onclick: () => run(confirm(r.id)) }, t('ui.confirm')),
  )
}

async function confirm(id: string): Promise<void> {
  await host.request('confirm', { id })
  await reload()
}

const recordOf = (x: { annId?: string }): RecordInfo | undefined => project.annotations.find((r) => r.id === x.annId)

function showEdge(e: FlowEdge): void {
  const r = recordOf(e)
  if (r) {
    selected = undefined
    detail.replaceChildren(recordBox(r))
  } else if (e.note) {
    selected = undefined
    detail.replaceChildren(h('div', {}, t(`note.${e.note}`)))
  }
}

async function openAt(file: string, line: number): Promise<void> {
  if (!host.preview) await host.request('open', { file, line })
  else detail.append(await sourceBox(file, line))
}

async function sourceBox(file: string, line: number): Promise<HTMLElement> {
  detail.querySelector('.source')?.remove()
  const { from, lines } = await host.request('source', { file, line })
  return h('div', { className: 'source' }, ...lines.map((text, i) => h('div', { className: from + i === line ? 'here' : '' }, h('i', {}, String(from + i)), text || ' ')))
}

async function showNode(n: TypeRef & Partial<FlowNode>): Promise<void> {
  selected = n.id
  const full: FlowNode = { depth: 0, ...n }
  const record = recordOf(full)
  const states = [t(`kind.${n.kind}`), n.op && n.op !== 'unknown' && t(`op.${n.op}`), n.uncertain && t('uncertain'), describe(t, full)].filter(Boolean).join(' · ')
  const chips = (n.types ?? []).map((x) => h('button', { className: 'chip', onclick: () => run(pick(x)) }, x.label, ' ', h('span', { className: 'muted' }, t(`kind.${x.kind}`))))
  const reachBox = h('div', { className: 'reach small' })
  detail.replaceChildren(
    ...[
      h('h2', { className: 'break' }, n.label),
      h('div', { className: 'muted break' }, states),
      h('div', { className: 'muted small break' }, `${n.file}:${n.line}`),
      h('div', {}, h('button', { className: 'action', onclick: () => run(host.request('open', { file: n.file, line: n.line })) }, t('ui.open'))),
      record && recordBox(record),
      chips.length > 0 && h('div', { className: 'chips small' }, h('span', { className: 'muted' }, `${t('ui.types')}:`), ...chips),
      reachBox,
    ].filter((x): x is HTMLElement => !!x),
  )
  const [reach, source] = await Promise.all([n.kind === 'endpoint' ? null : host.request('reach', { node: n.id }), host.preview ? sourceBox(n.file, n.line) : null])
  if (selected !== n.id) return
  if (reach) reachBox.replaceChildren(...reachList(reach))
  if (source) detail.insertBefore(source, reachBox)
}

function reachList(reach: EndpointRef[]): HTMLElement[] {
  if (!reach.length) return [h('div', { className: 'muted' }, t('ui.reachNone'))]
  const rows = reach.map((e) => h('button', { className: 'row', onclick: () => run(showEndpoint(e.id, selected ? { node: selected } : {})) }, httpTag(e.http), h('span', { className: 'break' }, e.path)))
  return [h('div', { className: 'muted' }, t('ui.reach', { count: reach.length })), ...rows]
}

/** A click: show the details and, in VS Code, open the file beside the map. */
async function pick(n: TypeRef & Partial<FlowNode>): Promise<void> {
  await Promise.all([showNode(n), host.preview ? null : host.request('open', { file: n.file, line: n.line })])
}

// --- life cycle ---------------------------------------------------------------------------------------------

async function reload(): Promise<void> {
  const keep = current
  const node = selected
  project = await host.request('project', {})
  flows.clear()
  if (!project.endpoints.length) return showEmpty()
  showMessage()
  renderSide()
  const id = project.endpoints.some((e) => e.id === keep) ? keep : undefined
  if (id) await showEndpoint(id, { ...(node ? { node } : {}), view: graph.view() })
  else await showFirst()
}

async function showFirst(): Promise<void> {
  const first = project.endpoints.find((e) => e.writes) ?? project.endpoints[0]
  if (first) await showEndpoint(first.id)
}

function showEmpty(): void {
  showMessage(h('h1', {}, t('ui.empty')), h('p', {}, t('ui.emptyWhy')))
}

async function start(): Promise<void> {
  showMessage(h('p', { className: 'muted' }, t('ui.loading')))
  if (saved.direction === 'TB') graph.turn()
  project = await host.request('project', {})
  let shown: { endpoint: string; node?: string } | undefined
  let ready = false
  host.onEvent((e) => {
    if (e.event === 'changed') run(reload())
    else {
      shown = e
      if (ready) run(showEndpoint(e.endpoint, e.node ? { node: e.node } : {}))
    }
  })
  new ResizeObserver(() => graph.resize()).observe(graphBox)
  // VS Code changes the class and the variables of the page when the theme changes.
  const themed = new MutationObserver(() => graph.restyle())
  themed.observe(document.body, { attributes: true, attributeFilter: ['class'] })
  themed.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] })
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => graph.restyle())

  if (!project.endpoints.length) return showEmpty()
  showMessage()
  ready = true
  renderSide()
  if (shown) await showEndpoint(shown.endpoint, shown.node ? { node: shown.node } : {})
  else if (current && project.endpoints.some((e) => e.id === current)) await showEndpoint(current, saved.view ? { view: saved.view } : {})
  else await showFirst()
}

start().catch((e: unknown) => {
  console.error(e instanceof Error ? e.stack : e)
  showMessage(h('p', { className: 'warning', role: 'alert' }, t('ui.error', { message: errorText(t, e) })))
})
