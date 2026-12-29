import { type EndpointRef, type Flow, type FlowEdge, type FlowNode, type Marks, type ProjectSummary, type RecordInfo, type TypeRef } from '../core/types'
import { localDay } from '../shared/dates'
import { errorText, toLocale, translator } from '../shared/messages'
import { h, icon, iconButton } from './dom'
import { describe, GraphView, summary, transaction, type Direction, type View } from './graph'
import { connect } from './host'
import { ListView, type ListState } from './list'
import { Message, showProgress } from './message'
import { Minimap } from './minimap'
import { httpTag, recordTitle, rowTag } from './parts'
import { PathFind } from './path-find'
import type { Layout } from '../shared/layout'
import { toMermaid } from '../shared/mermaid'
import type { ShowTarget } from '../shared/protocol'
import { Splitter } from './splitter'
import { sqlBlocks } from './sql-view'
import './style.css'

interface State extends ListState {
  /** URI of the folder, by which the extension connects a restored tab. */
  project?: string
  endpoint?: string
  direction?: Direction
  /** The user has chosen the direction. */
  turned?: boolean
  view?: View
  /** The steps of the path whose calls are folded away. */
  folded?: string[]
}

const host = connect()
const t = translator(toLocale(document.documentElement.lang))
const saved = (host.loadState() ?? {}) as State
const message = new Message(t)
const app = document.getElementById('app') as HTMLDivElement
if (host.preview) document.body.classList.add('standalone')

let project: ProjectSummary
let current = saved.endpoint
let selected: string | undefined
const flows = new Map<string, Promise<Flow>>()
let shownFlow: Flow | undefined
/** The table in the details. */
let shownTable: string | undefined
/** Changed code, once an API was picked among those it affects. */
let marks: Marks | undefined

// --- page ----------------------------------------------------------------------------------------------

const heading = h('h2', { className: 'break' }, t('ui.pick'))
const copyButton = iconButton('copy', t('ui.copyMermaid'), () => run(copyMermaid()))
copyButton.hidden = true
const findButton = iconButton('search', t('ui.findStep', { key: /Mac/.test(navigator.userAgent) ? '⌘F' : 'Ctrl+F' }), () => pathFind.open())
findButton.hidden = true
const backButton = iconButton('back', t('ui.back'), () => run(travel(-1)))
const forwardButton = iconButton('forward', t('ui.forward'), () => run(travel(1)))
const graphBox = h('div', { id: 'graph', tabIndex: 0 })
graphBox.setAttribute('role', 'application')
graphBox.setAttribute('aria-label', t('ui.graph'))
const detail = h('div', { id: 'detail-body' }, h('div', { className: 'muted' }, t('ui.hint')))

const layout = host.loadLayout()
const dockButtons = h('div', {})
const openDetail = iconButton('dockRight', t('ui.detailOpen'), () => arrange({ closed: false }))
const splitter = new Splitter(t('ui.resize'), layout, () => host.saveLayout(layout))
function arrange(change: Partial<Layout>): void {
  Object.assign(layout, change)
  app.dataset.dock = layout.dock
  app.classList.toggle('no-detail', layout.closed)
  splitter.apply()
  openDetail.hidden = !layout.closed
  const other = layout.dock === 'right' ? 'bottom' : 'right'
  dockButtons.replaceChildren(
    iconButton(other === 'right' ? 'dockRight' : 'dockBottom', t(other === 'right' ? 'ui.dockRight' : 'ui.dockBottom'), () => arrange({ dock: other })),
    iconButton('close', t('ui.detailClose'), () => arrange({ closed: true })),
  )
  if (Object.keys(change).length) host.saveLayout(layout)
}
/** Explains the kinds of lines, when the path has any. */
const legend = h('div', { id: 'legend', className: 'small muted' })
const foldButton = h('button', { className: 'icon-button', onclick: () => graph.foldAll() })
/** The button folds the path, or unfolds it as soon as something is folded, which is remembered. */
function showFolding(): void {
  const isFolded = graph.folded.length > 0
  const label = t(isFolded ? 'ui.unfoldAll' : 'ui.foldAll')
  foldButton.replaceChildren(icon(isFolded ? 'unfold' : 'fold'))
  foldButton.title = label
  foldButton.setAttribute('aria-label', label)
  save()
}
const pathFind: PathFind = new PathFind({
  t,
  nodes: () => shownFlow?.nodes ?? [],
  onFound: (found, typed) => {
    graph.mark(new Set(found.map((n) => n.id)))
    if (typed) graph.bring()
  },
  onGo: (n) => (graph.select(n.id), showFolding(), run(showNode(n))),
  onClose: () => graphBox.focus(),
})
const minimap: Minimap = new Minimap({
  t,
  layout,
  overview: () => graph.overview(),
  onMove: (to) => graph.moveTo(to),
  onZoom: (factor, at) => graph.zoomAt(factor, at),
  onPan: (by) => graph.panBy(by),
  onDone: () => host.saveLayout(layout),
})
const mapButton = iconButton('map', t('ui.mapToggle'), () => {
  if (layout.mapHidden) delete layout.mapHidden
  else layout.mapHidden = true
  showMinimap()
  host.saveLayout(layout)
})
function showMinimap(): void {
  minimap.apply()
  mapButton.setAttribute('aria-pressed', String(minimap.isShown))
  // There is no room for it.
  mapButton.disabled = !layout.mapHidden && !minimap.isShown
}
const controls = h(
  'div',
  { id: 'controls' },
  mapButton,
  foldButton,
  iconButton('plus', t('ui.zoomIn'), () => graph.zoomBy(1.25)),
  iconButton('minus', t('ui.zoomOut'), () => graph.zoomBy(0.8)),
  iconButton('fit', t('ui.fit'), () => graph.fit(true)),
  iconButton('turn', t('ui.direction'), () => (graph.turn(), save())),
)
/** In VS Code the list is in the side bar; a page in a browser has to show it itself. */
const list = host.preview
  ? new ListView({
      host,
      t,
      saved,
      onEndpoint: (id, at) => run(showTarget({ endpoint: id, ...at })),
      onCode: (item, marks) => run(showTarget({ code: item, ...(marks ? { marks } : {}) })),
      onRecord: (r) => detail.replaceChildren(recordBox(r)),
      onOpen: (file, line) => run(openAt(file, line)),
      onHover: (id) => void loadFlow(id).catch(() => undefined),
      onRecorded: () => reload(),
      onChange: () => save(),
      onError: (e) => report(e),
    })
  : undefined
const listButton = iconButton('list', t('ui.showList'), () => run(host.request('list', {})))
listButton.hidden = !!list
app.classList.toggle('with-list', !!list)
app.append(
  ...(list ? [list.element] : []),
  h(
    'div',
    { id: 'content' },
    h('main', { id: 'main' }, h('div', { id: 'title' }, listButton, backButton, forwardButton, heading, findButton, copyButton, openDetail), h('div', { id: 'stage' }, graphBox, pathFind.element, legend, minimap.element, controls)),
    h('section', { id: 'detail' }, splitter.element, h('div', { id: 'detail-bar' }, h('h3', {}, t('ui.detail')), dockButtons), detail),
  ),
)
arrange({})

const graph: GraphView = new GraphView({ container: graphBox, t, onNode: (n) => run(pick(n)), onFocus: (n) => run(showNode(n)), onEdge: showEdge, onFold: (id) => run(folded(id)), onViewChange: () => save(), onDraw: () => minimap.draw(), corner: () => minimap.covers() })

const report = (e: unknown): void => {
  detail.replaceChildren(h('div', { className: 'warning', role: 'alert' }, t('ui.error', { message: errorText(t, e) })))
}
/** Event handlers start asynchronous work; its errors are shown instead of being lost. */
const run = (work: Promise<unknown>): void => void work.catch(report)

/** Nothing is saved until the first endpoint is shown, or it would overwrite what is to be restored. */
let settled = false
const save = (): void => {
  if (settled) host.saveState({ project: document.body.dataset.folder ?? project.name, endpoint: current, ...list?.state, direction: graph.direction, turned: graph.turned, view: graph.view(), folded: graph.folded } satisfies State)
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

interface Place {
  endpoint: string
  node?: string
}
/** Where the user has been; `here` is the index of what is shown. */
let places: Place[] = []
let here = -1

function visit(place: Place): void {
  const now = places[here]
  if (now?.endpoint !== place.endpoint) places = [...places.slice(0, here + 1), place].slice(-50)
  else places[here] = place
  if (now?.endpoint !== place.endpoint) here = places.length - 1
  showWays()
}

function showWays(): void {
  backButton.disabled = here <= 0
  forwardButton.disabled = here >= places.length - 1
}

async function travel(step: number): Promise<void> {
  // An endpoint may have disappeared since.
  const now = places[here]
  places = places.filter((p) => p === now || project.endpoints.some((e) => e.id === p.endpoint))
  here = now ? places.indexOf(now) : -1
  const target = places[here + step]
  if (!target) return showWays()
  here += step
  await showEndpoint(target.endpoint, target.node ? { node: target.node } : {})
}

async function copyMermaid(): Promise<void> {
  if (!shownFlow) return
  const behind = (n: FlowNode): string => {
    const folding = graph.foldingOf(n.id)
    return folding?.folded ? summary(t, folding) : ''
  }
  await navigator.clipboard.writeText(toMermaid(graph.shown(), (n) => [n.io ? t(`io.${n.io}`) : t(`kind.${n.kind}`), n.kind === 'endpoint' ? '' : n.note || n.kind === 'sql' ? describe(t, n) : '', behind(n)].filter(Boolean).join(' · ')))
  copyButton.replaceChildren(icon('done'))
  copyButton.title = t('ui.copied')
  setTimeout(() => {
    copyButton.replaceChildren(icon('copy'))
    copyButton.title = t('ui.copyMermaid')
  }, 1500)
}

function renderLegend(flow: Flow): void {
  legend.replaceChildren(
    ...[
      flow.nodes.some((n) => marks?.changed.includes(n.id)) && h('span', { className: 'line changed' }, t('ui.legend.changed')),
      flow.nodes.some((n) => marks?.near.includes(n.id)) && h('span', { className: 'line near' }, t('ui.legend.near')),
      flow.edges.some((e) => e.uncertain) && h('span', { className: 'line doubt' }, t('ui.legend.uncertain')),
      flow.edges.some((e) => e.source) && h('span', { className: 'line added' }, t('ui.legend.added')),
    ].filter((x): x is HTMLElement => !!x),
  )
}

/** What the user looks at, to be shown again on the new map. A table is shown over the node that was selected before. */
const looking = (): { view: View; node?: string; table?: string } => {
  const node = shownTable ? places[here]?.node : selected
  return { view: graph.view(), ...(node ? { node } : {}), ...(shownTable ? { table: shownTable } : {}) }
}

/** `again` keeps what the user looks at when the path arrives, which may be something else than before it was asked for. */
async function showEndpoint(id: string, wanted: { node?: string; view?: View; again?: true } = {}): Promise<void> {
  const endpoint = project.endpoints.find((e) => e.id === id)
  if (!endpoint) return
  current = id
  if (list) list.mark(id)
  else void host.request('shown', { endpoint: id })
  const flow = await loadFlow(id)
  if (current !== id) return // a newer selection overtook this one
  const options: { node?: string; view?: View; table?: string } = wanted.again ? looking() : wanted
  shownFlow = flow
  copyButton.hidden = false
  findButton.hidden = false
  heading.replaceChildren(httpTag(endpoint.http), ` ${endpoint.path}`)
  renderLegend(flow)
  graph.mark(new Set())
  graph.show(id, flow, marks, options.view)
  showFolding()
  const node = flow.nodes.find((n) => n.id === options.node) ?? flow.nodes.find((n) => n.kind === 'controller' || n.kind === 'handler') ?? flow.nodes[0]
  visit({ endpoint: id, ...(node ? { node: node.id } : {}) })
  if (node) {
    graph.select(node.id)
    // Unfolds the way to it.
    showFolding()
    await (options.table ? showTable(options.table) : showNode(node))
  }
  pathFind.search()
  settled = true
  save()
}

// --- details -----------------------------------------------------------------------------------------------

/** What was added on top of the static analysis, by whom, and on what grounds. */
function recordBox(r: RecordInfo): HTMLElement {
  const agreed = r.confirmed && r.status === 'ok'
  return h(
    'div',
    { className: 'record small' },
    h('b', {}, t(r.type === 'checked' ? 'ui.checked' : 'ui.added')),
    h('div', { className: 'break' }, recordTitle(t, r)),
    h('div', { className: 'muted' }, t('ui.addedBy', { who: t(r.addedBy === 'agent' ? 'ui.agent' : 'ui.human'), date: localDay(r.addedAt) })),
    r.status !== 'ok' && h('div', { className: 'warning' }, `${t(r.status)}. ${t('ui.staleHint')}`),
    h('div', { className: 'break' }, `${t('ui.evidence')}: `, h('button', { className: 'break', onclick: () => run(openAt(r.file, r.line)) }, `${r.file}:${r.line}`)),
    r.snippet && h('code', { className: 'break' }, r.snippet),
    r.note && h('div', { className: 'break' }, r.note),
    agreed
      ? h('div', { className: 'muted' }, t('ui.confirmedOn', { date: localDay(r.confirmedAt ?? '') }))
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

/** SQL and entities on the way from a node, in the order in which the path reaches them. */
function dataBelow(start: string): FlowNode[] {
  if (!shownFlow) return []
  const seen = new Set([start])
  for (const id of seen) for (const e of shownFlow.edges) if (e.from === id && !e.io) seen.add(e.to)
  seen.delete(start)
  return shownFlow.nodes.filter((n) => seen.has(n.id) && (n.kind === 'sql' || n.kind === 'entity' || n.kind === 'external'))
}

/** After a step was folded or unfolded, its details say so. */
async function folded(id: string): Promise<void> {
  showFolding()
  const node = shownFlow?.nodes.find((n) => n.id === id)
  if (node) await showNode(node)
}

/** Folds what comes after a step, or tells what is folded there and shows it. */
function foldRow(id: string): HTMLElement | false {
  const folding = shownFlow?.nodes.some((n) => n.id === id) && graph.foldingOf(id)
  if (!folding) return false
  const label = folding.folded ? t('fold.show', { count: folding.steps }) : t('fold.hide', { count: folding.steps })
  return h('button', { className: 'fold', onclick: () => graph.fold(id) }, icon(folding.folded ? 'unfold' : 'fold'), label)
}

const section = (title: string, ...content: HTMLElement[]): HTMLElement => h('div', { className: 'block' }, h('h3', {}, title), ...content)

function dataList(id: string): HTMLElement | false {
  const data = dataBelow(id)
  if (!data.length) return false
  const rows = data.map((d) =>
    h(
      'button',
      { className: 'datum', title: `${d.file}:${d.line}`, onclick: () => (graph.select(d.id), showFolding(), run(pick(d))) },
      h('span', { className: `op ${d.kind === 'external' ? d.kind : (d.op ?? '')}` }, d.kind === 'external' ? t('ui.external') : d.op && d.op !== 'unknown' ? t(`op.${d.op}`) : t(`kind.${d.kind}`)),
      h('span', { className: 'cut' }, d.label),
      h('span', { className: 'muted cut' }, describe(t, d)),
    ),
  )
  const block = section(t('ui.data', { count: data.length }), ...rows)
  block.classList.add('data')
  return block
}

/** A chip for each table; one that is written is marked. */
function tableChips(n: Partial<FlowNode>): HTMLElement | false {
  if (n.kind === 'sql' && !n.tables && n.note !== 'sqlNotFound' && shownFlow?.nodes.some((x) => x.id === n.id)) return section(t('ui.tables'), h('div', { className: 'muted small' }, t('ui.tablesUnknown')))
  if (!n.tables?.length) return false
  const chips = n.tables.map((x) => {
    const state = [x.op && t(`op.${x.op}`), x.uncertain && t('uncertain'), x.along && t('ui.along')].filter(Boolean).join(', ')
    return h('button', { className: 'chip', onclick: () => run(showTable(x.id)) }, x.name, state && h('span', { className: 'muted' }, ` ${state}`))
  })
  return section(t('ui.tables'), h('div', { className: 'chips' }, ...chips))
}

/** Who writes and who reads a table. */
async function showTable(id: string): Promise<void> {
  selected = shownTable = id
  const table = await host.request('table', { id })
  if (selected !== id) return
  if (!pathFind.isOpen) {
    graph.mark(new Set(shownFlow?.nodes.filter((n) => n.tables?.some((x) => x.id === id)).map((n) => n.id)))
    graph.bring()
  }
  if (!table) return detail.replaceChildren(h('div', { className: 'muted' }, t('ui.tableNoReach')))
  const apis = (op: 'read' | 'write', title: 'ui.tableWrites' | 'ui.tableReads'): HTMLElement | false => {
    const list = table.reach.filter((e) => e.op === op)
    return list.length > 0 && section(t(title, { count: list.length }), ...list.map((e) => apiRow(e, e.node, e.along && t('ui.along'))))
  }
  const uses = table.uses.map((u) =>
    h('button', { className: 'datum', title: `${u.file}:${u.line}`, onclick: () => run(pick(u)) }, h('span', { className: `op ${u.op}` }, t(`op.${u.op}`)), h('span', { className: 'cut' }, u.label), h('span', { className: 'muted cut' }, `${u.along ? `${t('ui.along')} · ` : ''}${u.file.slice(u.file.lastIndexOf('/') + 1)}:${u.line}`)),
  )
  detail.replaceChildren(
    ...[
      h('div', { className: 'node-head' }, h('span', { className: 'kind table' }, t('kind.table')), h('h2', { className: 'break' }, table.name), table.uncertain && h('div', { className: 'muted' }, `${t('uncertain')} · ${t('ui.tableDynamic')}`)),
      apis('write', 'ui.tableWrites'),
      apis('read', 'ui.tableReads'),
      !table.reach.length && h('div', { className: 'muted' }, t('ui.tableNoReach')),
      section(t('ui.tableUses', { count: uses.length }), ...uses),
    ].filter((x): x is HTMLElement => !!x),
  )
}

async function showNode(given: TypeRef & Partial<FlowNode>): Promise<void> {
  if (given.kind === 'table') return showTable(given.id)
  // A result of the search or a use of a table says less than the step of the path that it is.
  const n = shownFlow?.nodes.find((x) => x.id === given.id) ?? given
  selected = n.id
  shownTable = undefined
  // The steps that use the table that was shown before.
  if (!pathFind.isOpen) graph.mark(new Set())
  const full: FlowNode = { depth: 0, ...n }
  const record = recordOf(full)
  if (shownFlow?.nodes.some((x) => x.id === n.id) && current) visit({ endpoint: current, node: n.id })
  const states = [transaction(n), n.op && n.op !== 'unknown' && t(`op.${n.op}`), n.uncertain && t('uncertain'), describe(t, full)].filter(Boolean).join(' · ')
  const types = (n.types ?? []).map((x) => h('button', { className: 'chip', onclick: () => run(pick(x)) }, x.label, ' ', h('span', { className: 'muted' }, t(`kind.${x.kind}`))))
  const sqlBox = h('div', { className: 'block' })
  const reachBox = h('div', { className: 'block' })
  detail.replaceChildren(
    ...[
      h('div', { className: 'node-head' }, h('span', { className: `kind ${n.kind}` }, t(`kind.${n.kind}`)), h('h2', { className: 'break' }, n.label), states && h('div', { className: 'muted break' }, states)),
      h('button', { className: 'file', title: t('ui.open'), onclick: () => run(host.request('open', { file: n.file, line: n.line })) }, icon('open'), h('span', { className: 'break' }, `${n.file}:${n.line}`)),
      foldRow(n.id),
      record && recordBox(record),
      tableChips(full),
      sqlBox,
      dataList(n.id),
      types.length > 0 && section(t('ui.types'), h('div', { className: 'chips' }, ...types)),
      reachBox,
    ].filter((x): x is HTMLElement => !!x),
  )
  const hasSql = n.kind === 'sql' || n.kind === 'repository'
  const [reach, source, sql] = await Promise.all([n.kind === 'endpoint' ? null : host.request('reach', { node: n.id }), host.preview ? sourceBox(n.file, n.line) : null, hasSql ? host.request('sql', { node: n.id }) : []])
  // Something else is shown by now, or the same node once more.
  if (!reachBox.isConnected) return
  sqlBox.replaceChildren(...sqlBlocks(t, sql, (file, line) => run(openAt(file, line))))
  if (reach) reachBox.replaceChildren(...reachList(reach))
  if (source) detail.insertBefore(source, reachBox)
}

function reachList(reach: EndpointRef[]): HTMLElement[] {
  if (!reach.length) return [h('div', { className: 'muted' }, t('ui.reachNone'))]
  return [h('h3', {}, t('ui.reach', { count: reach.length })), ...reach.map((e) => apiRow(e, selected))]
}

/** Leads to the path of an API, with one of its nodes selected. */
const apiRow = (e: EndpointRef, node?: string, remark?: string | false): HTMLElement =>
  h('button', { className: 'row', title: `${e.http} ${e.path}`, onclick: () => run(showEndpoint(e.id, node ? { node } : {})) }, rowTag(e.http), h('span', { className: 'cut' }, e.path), remark && h('span', { className: 'flags' }, remark))

/** A click: show the details and, in VS Code, open the file beside the map. */
async function pick(n: TypeRef & Partial<FlowNode>): Promise<void> {
  await Promise.all([showNode(n), host.preview ? null : host.request('open', { file: n.file, line: n.line })])
}

// --- life cycle ---------------------------------------------------------------------------------------------

async function reload(): Promise<void> {
  const keep = current
  project = await host.request('project', {})
  flows.clear()
  if (!project.endpoints.length) return message.empty()
  message.hide()
  if (list) run(list.show(project))
  const id = project.endpoints.some((e) => e.id === keep) ? keep : undefined
  if (id) await showEndpoint(id, { again: true })
  else await showFirst()
}

async function showFirst(): Promise<void> {
  const first = project.endpoints.find((e) => e.writes) ?? project.endpoints[0]
  if (first) await showEndpoint(first.id)
}

/** Shows what was picked in the side bar or in the editor. */
async function showTarget(target: ShowTarget): Promise<void> {
  if ('endpoint' in target) marks = target.marks
  if ('endpoint' in target) return showEndpoint(target.endpoint, target.node ? { node: target.node } : {})
  // The details are all there is to see of these.
  if (layout.closed) arrange({ closed: false })
  if ('code' in target) return showNode(target.code)
  const record = project.annotations.find((r) => r.id === target.record)
  if (record) detail.replaceChildren(recordBox(record))
}

/** What the page showed before it was reloaded, or else the first endpoint. */
async function showInitial(): Promise<void> {
  if (current && project.endpoints.some((e) => e.id === current)) await showEndpoint(current, saved.view ? { view: saved.view } : {})
  else await showFirst()
}

let state: 'loading' | 'failed' | 'ready' = 'loading'
/** Settles once the first path is there. */
let initial: Promise<void>

/** Asks for the project the first time, and again after that has failed. */
async function load(): Promise<void> {
  state = 'loading'
  const stopProgress = showProgress(host, t, message)
  try {
    project = await host.request('project', {}).finally(stopProgress)
  } catch (e) {
    state = 'failed'
    return message.error(e)
  }
  state = 'ready'
  if (project.endpoints.length) {
    message.hide()
    if (list) run(list.show(project))
  } else message.empty()
  await showInitial().catch(report)
}

async function start(): Promise<void> {
  if (saved.direction) graph.restore(saved.direction, !!saved.turned, saved.endpoint, saved.folded)
  initial = load()
  host.onEvent((e) => {
    if (e.event === 'changed') {
      if (state === 'ready') run(reload())
      else if (state === 'failed') initial = load()
    }
    // Not before the first path is there, which would replace what was asked for.
    else if (e.event === 'show') run(initial.then(() => showTarget(e.target)))
  })
  showMinimap()
  new ResizeObserver(() => {
    graph.resize()
    showMinimap()
  }).observe(graphBox)
  // VS Code changes the class and the variables of the page when the theme changes.
  const themed = new MutationObserver(() => graph.restyle())
  themed.observe(document.body, { attributes: true, attributeFilter: ['class'] })
  themed.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] })
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => graph.restyle())
  await initial
}

document.addEventListener('keydown', (e) => {
  if (e.key.toLowerCase() !== 'f' || !(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || !shownFlow) return
  e.preventDefault()
  pathFind.open()
})
if (!list) {
  document.addEventListener('keydown', (e) => {
    if (e.key !== '/' || e.target instanceof HTMLInputElement) return
    e.preventDefault()
    run(host.request('list', {}))
  })
}

start().catch((e: unknown) => message.error(e))
