import { openGaps, type EndpointInfo, type EndpointRef, type Flow, type FlowEdge, type FlowNode, type FoundCode, type ProjectSummary, type RecordInfo, type TypeRef } from '../core/types'
import { errorText, progressText, toLocale, translator } from '../shared/messages'
import { h, icon, iconButton } from './dom'
import { describe, GraphView, type Direction, type View } from './graph'
import { groupEndpoints } from './groups'
import { connect } from './host'
import './style.css'

/** Which endpoints the list is limited to. */
type Only = 'all' | 'writes' | 'uncertain'

interface State {
  /** Tells the extension which folder a restored tab belongs to. */
  project?: string
  endpoint?: string
  filter?: string
  only?: Only
  direction?: Direction
  view?: View
}

/** After this long without news, the page says so: large projects take long, but they keep moving. */
const QUIET_S = 5

const host = connect()
const t = translator(toLocale(document.documentElement.lang))
const saved = (host.loadState() ?? {}) as State
const app = document.getElementById('app') as HTMLDivElement
if (host.preview) document.body.classList.add('standalone')

let project: ProjectSummary
let current = saved.endpoint
let selected: string | undefined
let showingGaps = false
let only: Only = saved.only ?? 'all'
/** Groups of the list that were opened or closed by hand. */
const toggled = new Map<string, boolean>()
let found: FoundCode = { items: [], total: 0 }
const flows = new Map<string, Promise<Flow>>()
let shownFlow: Flow | undefined

// --- page ----------------------------------------------------------------------------------------------

const stats = h('div', { className: 'muted small' })
const problem = h('div', { className: 'warning small', hidden: true })
const tab = (id: string, onclick: () => void): HTMLButtonElement => {
  const button = h('button', { id, className: 'tab', onclick })
  button.setAttribute('role', 'tab')
  return button
}
const endpointsTab = tab('endpoints', () => showGaps(false))
const gapsTab = tab('gaps', () => showGaps(true))
const tabs = h('div', { className: 'tabs' }, endpointsTab, gapsTab)
tabs.setAttribute('role', 'tablist')
const filter = h('input', { id: 'filter', type: 'search', placeholder: t('ui.filter'), value: saved.filter ?? '', oninput: () => (search(), save()) })
filter.setAttribute('aria-label', t('ui.filter'))
const chip = (value: Only, text: string): HTMLButtonElement => h('button', { className: 'filter-chip', value, onclick: () => ((only = value), renderEndpoints(), save()) }, text)
const chips = h('div', { className: 'filters' }, chip('all', t('ui.all')), chip('writes', t('ui.writes')), chip('uncertain', t('ui.uncertainOnly')))
const searchBox = h('div', { className: 'search' }, icon('search'), filter)
const list = h('div', { id: 'list' })
const heading = h('h2', { className: 'break' }, t('ui.pick'))
const backButton = iconButton('back', t('ui.back'), () => run(travel(-1)))
const forwardButton = iconButton('forward', t('ui.forward'), () => run(travel(1)))
const graphBox = h('div', { id: 'graph', tabIndex: 0 })
graphBox.setAttribute('role', 'application')
graphBox.setAttribute('aria-label', t('ui.graph'))
const detail = h('section', { id: 'detail' }, h('div', { className: 'muted' }, t('ui.hint')))
/** Explains the kinds of lines, when the path has any. */
const legend = h('div', { id: 'legend', className: 'small muted' })
const controls = h(
  'div',
  { id: 'controls' },
  iconButton('plus', t('ui.zoomIn'), () => graph.zoomBy(1.25)),
  iconButton('minus', t('ui.zoomOut'), () => graph.zoomBy(0.8)),
  iconButton('fit', t('ui.fit'), () => graph.fit(true)),
  iconButton('turn', t('ui.direction'), () => (graph.turn(), save())),
)
app.append(
  h('aside', { id: 'side' }, h('header', {}, stats, problem, searchBox, tabs, chips), list),
  h('main', { id: 'main' }, h('div', { id: 'title' }, backButton, forwardButton, heading), h('div', { id: 'stage' }, graphBox, legend, controls)),
  detail,
)

const graph = new GraphView({ container: graphBox, t, onNode: (n) => run(pick(n)), onFocus: (n) => run(showNode(n)), onEdge: showEdge, onViewChange: () => save() })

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
  if (settled) host.saveState({ project: project.name, endpoint: current, filter: filter.value, only, direction: graph.direction, view: graph.view() } satisfies State)
}

// --- list ------------------------------------------------------------------------------------------------

const httpTag = (http: string): HTMLElement => h('span', { className: `http ${/^[A-Z]+$/.test(http) ? http : ''}` }, http)

function endpointRow(e: EndpointInfo, text: string): HTMLElement {
  const flags = h(
    'span',
    { className: 'flags' },
    e.source && h('span', { className: 'added' }, t(e.stale ? 'stale' : e.confirmed ? 'confirmed' : 'added')),
    e.uncertain && h('span', { className: 'doubt' }, t('uncertain')),
    e.writes && h('span', {}, t('op.write')),
  )
  const row = h('button', { className: 'row', title: `${e.http} ${e.path}\n${e.handler}`, onclick: () => run(showEndpoint(e.id)) }, httpTag(e.http), h('span', { className: 'cut' }, text), flags)
  row.dataset.id = e.id
  row.setAttribute('aria-current', String(e.id === current))
  // Start loading as soon as the pointer rests on a row.
  row.addEventListener('mouseenter', () => void loadFlow(e.id).catch(() => undefined))
  return row
}

const isShown = (e: EndpointInfo): boolean => only === 'all' || (only === 'writes' ? e.writes : e.uncertain)

function renderEndpoints(): void {
  const text = filter.value.trim().toLowerCase()
  for (const c of chips.querySelectorAll('button')) c.setAttribute('aria-pressed', String(c.value === only))
  const shown = project.endpoints.filter((e) => isShown(e) && `${e.http} ${e.path} ${e.handler}`.toLowerCase().includes(text))
  const groups = groupEndpoints(shown)
  const content = groups.flatMap(({ name, items }): HTMLElement[] => {
    const rows = (): HTMLElement[] => items.map(({ endpoint, rest }) => endpointRow(endpoint, rest))
    if (!name) return rows()
    // While searching everything is open; otherwise only the group of the current endpoint.
    const open = toggled.get(name) ?? (!!text || items.some((i) => i.endpoint.id === current))
    const header = h('button', { className: 'group-header', title: name, onclick: () => (toggled.set(name, !open), renderEndpoints()) }, icon('chevron'), h('span', { className: 'cut' }, name), h('span', { className: 'count' }, String(items.length)))
    header.setAttribute('aria-expanded', String(open))
    return [header, ...(open ? [h('div', { className: 'grouped' }, ...rows())] : [])]
  })
  const code = text ? codeResults() : []
  if (code.length && content.length) content.unshift(h('h3', { className: 'section' }, `${t('ui.endpoints')} ${shown.length}`))
  // Keep the place in a long list when it is drawn again.
  const { scrollTop } = list
  list.replaceChildren(...content, ...code)
  if (!list.childElementCount) list.append(h('div', { className: 'empty' }, t('ui.noMatch')))
  list.scrollTop = scrollTop
}

/** Services, mappers, SQL and types whose name matches: the way from code to the APIs that use it. */
function codeResults(): HTMLElement[] {
  if (!found.items.length) return []
  const rows = found.items.map((x) =>
    h('button', { className: 'item', title: `${x.file}:${x.line}`, onclick: () => run(showNode(x)) }, h('div', { className: 'cut' }, x.label), h('div', { className: 'muted small cut' }, [t(`kind.${x.kind}`), x.sub].filter(Boolean).join(' · '))),
  )
  const more = found.total - found.items.length
  return [h('h3', { className: 'section' }, `${t('ui.code')} ${found.total}`), ...rows, ...(more > 0 ? [h('div', { className: 'empty small' }, t('ui.more', { count: more }))] : [])]
}

let searchTimer: ReturnType<typeof setTimeout> | undefined
function search(): void {
  if (showingGaps) showGaps(false)
  toggled.clear()
  if (!filter.value.trim()) found = { items: [], total: 0 }
  renderEndpoints()
  list.scrollTop = 0
  clearTimeout(searchTimer)
  searchTimer = setTimeout(() => run(findCode()), 150)
}

async function findCode(): Promise<void> {
  const text = filter.value
  const result: FoundCode = text.trim() ? await host.request('find', { text }) : { items: [], total: 0 }
  if (text !== filter.value) return // typed on meanwhile
  found = result
  if (!showingGaps) renderEndpoints()
}

function gapItem(label: string, sub: string, file: string, line: number): HTMLElement {
  return h('button', { className: 'item', title: `${file}:${line}`, onclick: () => run(openAt(file, line)) }, h('div', { className: 'break' }, label), h('div', { className: 'muted small break' }, sub))
}

function renderGapList(): void {
  const g = project.gaps
  const group = (title: string, items: HTMLElement[], hint = ''): Node[] =>
    items.length ? [h('h3', { className: 'section' }, `${title} ${items.length}`), ...(hint ? [h('div', { className: 'hint muted small' }, hint)] : []), ...items] : []
  const records = [...g.broken, ...g.stale].flatMap((id) => project.annotations.find((r) => r.id === id) ?? [])
  list.replaceChildren(
    ...group(t('gaps.candidates'), g.entryCandidates.map((c) => gapItem(shortMethod(c.id), `→ ${c.reaches.join(', ')}`, c.file, c.line)), t('gaps.candidatesHint')),
    ...group(t('gaps.uncertain'), g.uncertain.map((u) => gapItem(u.label, [t(`note.${u.note}`), u.detail].filter(Boolean).join(' · '), u.file, u.line))),
    ...group(t('gaps.records'), records.map((r) => {
      const item = gapItem(recordTitle(r), t(r.status === 'broken' ? 'broken' : 'stale'), r.file, r.line)
      item.addEventListener('click', () => detail.replaceChildren(recordBox(r)))
      return item
    })),
    ...group(t('gaps.files'), g.files.map((f) => gapItem(f.file, t(`file.${f.reason}`), f.file, f.line ?? 1))),
    ...(openGaps(g) ? [] : [h('div', { className: 'empty' }, t('gaps.none'))]),
    ...group(t('gaps.unused'), g.unusedStatements.map((u) => gapItem(u.statement, `${u.file}:${u.line}`, u.file, u.line))),
  )
}

function showGaps(show: boolean): void {
  showingGaps = show
  endpointsTab.setAttribute('aria-selected', String(!show))
  gapsTab.setAttribute('aria-selected', String(show))
  chips.hidden = show
  list.scrollTop = 0
  if (show) renderGapList()
  else renderEndpoints()
}

function renderSide(): void {
  const { stats: s, gaps: g } = project
  stats.replaceChildren(h('b', {}, project.name), ` ${t('ui.stats', { classes: s.javaClasses, mappers: s.mapperXml })}`)
  const count = (n: number): HTMLElement => h('span', { className: 'count' }, String(n))
  endpointsTab.replaceChildren(t('ui.endpoints'), count(s.endpoints))
  gapsTab.replaceChildren(t('ui.gaps'), count(openGaps(g)))
  gapsTab.title = t('gaps.detail', { candidates: g.entryCandidates.length, uncertain: g.uncertain.length, records: g.broken.length + g.stale.length, files: g.files.length })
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
  backButton.disabled = here <= 0
  forwardButton.disabled = here >= places.length - 1
}

async function travel(step: number): Promise<void> {
  // An endpoint may have disappeared since.
  places = places.filter((p, i) => i === here || project.endpoints.some((e) => e.id === p.endpoint))
  here = Math.min(here, places.length - 1)
  const target = places[here + step]
  if (!target) return
  here += step
  await showEndpoint(target.endpoint, target.node ? { node: target.node } : {})
}

function renderLegend(flow: Flow): void {
  legend.replaceChildren(
    ...[flow.edges.some((e) => e.uncertain) && h('span', { className: 'line doubt' }, t('ui.legend.uncertain')), flow.edges.some((e) => e.source) && h('span', { className: 'line added' }, t('ui.legend.added'))].filter((x): x is HTMLElement => !!x),
  )
}

async function showEndpoint(id: string, options: { node?: string; view?: View } = {}): Promise<void> {
  const endpoint = project.endpoints.find((e) => e.id === id)
  if (!endpoint) return
  current = id
  const row = [...list.querySelectorAll<HTMLElement>('.row')].find((r) => r.dataset.id === id)
  // Its group may be closed, for example after going back.
  if (!row && !showingGaps) renderEndpoints()
  for (const r of list.querySelectorAll<HTMLElement>('.row')) r.setAttribute('aria-current', String(r.dataset.id === id))
  const flow = await loadFlow(id)
  if (current !== id) return // a newer selection overtook this one
  shownFlow = flow
  heading.replaceChildren(httpTag(endpoint.http), ` ${endpoint.path}`)
  renderLegend(flow)
  graph.show(id, flow, options.view)
  const node = flow.nodes.find((n) => n.id === options.node) ?? flow.nodes.find((n) => n.kind === 'controller') ?? flow.nodes[0]
  visit({ endpoint: id, ...(node ? { node: node.id } : {}) })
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

/** SQL and entities on the way from a node, in the order in which the path reaches them. */
function dataBelow(start: string): FlowNode[] {
  if (!shownFlow) return []
  const seen = new Set([start])
  for (const id of seen) for (const e of shownFlow.edges) if (e.from === id && !e.io) seen.add(e.to)
  seen.delete(start)
  return shownFlow.nodes.filter((n) => seen.has(n.id) && (n.kind === 'sql' || n.kind === 'entity'))
}

const section = (title: string, ...content: HTMLElement[]): HTMLElement => h('div', { className: 'block' }, h('h3', {}, title), ...content)

function dataList(id: string): HTMLElement | false {
  const data = dataBelow(id)
  if (!data.length) return false
  const rows = data.map((d) =>
    h(
      'button',
      { className: 'datum', title: `${d.file}:${d.line}`, onclick: () => (graph.select(d.id), run(pick(d))) },
      h('span', { className: `op ${d.op ?? ''}` }, d.op && d.op !== 'unknown' ? t(`op.${d.op}`) : t(`kind.${d.kind}`)),
      h('span', { className: 'cut' }, d.label),
      h('span', { className: 'muted cut' }, describe(t, d)),
    ),
  )
  const block = section(t('ui.data', { count: data.length }), ...rows)
  block.classList.add('data')
  return block
}

async function showNode(n: TypeRef & Partial<FlowNode>): Promise<void> {
  selected = n.id
  const full: FlowNode = { depth: 0, ...n }
  const record = recordOf(full)
  if (shownFlow?.nodes.some((x) => x.id === n.id) && current) visit({ endpoint: current, node: n.id })
  const states = [n.op && n.op !== 'unknown' && t(`op.${n.op}`), n.uncertain && t('uncertain'), describe(t, full)].filter(Boolean).join(' · ')
  const types = (n.types ?? []).map((x) => h('button', { className: 'chip', onclick: () => run(pick(x)) }, x.label, ' ', h('span', { className: 'muted' }, t(`kind.${x.kind}`))))
  const reachBox = h('div', { className: 'block' })
  detail.replaceChildren(
    ...[
      h('div', { className: 'node-head' }, h('span', { className: `kind ${n.kind}` }, t(`kind.${n.kind}`)), h('h2', { className: 'break' }, n.label), states && h('div', { className: 'muted break' }, states)),
      h('button', { className: 'file', title: t('ui.open'), onclick: () => run(host.request('open', { file: n.file, line: n.line })) }, icon('open'), h('span', { className: 'break' }, `${n.file}:${n.line}`)),
      record && recordBox(record),
      dataList(n.id),
      types.length > 0 && section(t('ui.types'), h('div', { className: 'chips' }, ...types)),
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
  const rows = reach.map((e) => h('button', { className: 'row', title: `${e.http} ${e.path}`, onclick: () => run(showEndpoint(e.id, selected ? { node: selected } : {})) }, httpTag(e.http), h('span', { className: 'cut' }, e.path)))
  return [h('h3', {}, t('ui.reach', { count: reach.length })), ...rows]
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
  if (filter.value) await findCode()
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

/** Shows how far the first analysis is, until the function it returns is called. */
function showProgress(): () => void {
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
  showMessage(h('div', { className: 'progress' }, what, bar, at, time))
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

async function start(): Promise<void> {
  const stopProgress = showProgress()
  if (saved.direction === 'TB') graph.turn()
  project = await host.request('project', {}).finally(stopProgress)
  let shown: { endpoint: string; node?: string } | undefined
  let ready = false
  host.onEvent((e) => {
    if (e.event === 'changed') run(reload())
    else if (e.event === 'show') {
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
  if (filter.value) run(findCode())
  if (shown) await showEndpoint(shown.endpoint, shown.node ? { node: shown.node } : {})
  else if (current && project.endpoints.some((e) => e.id === current)) await showEndpoint(current, saved.view ? { view: saved.view } : {})
  else await showFirst()
}

document.addEventListener('keydown', (e) => {
  if (e.key === '/' && document.activeElement !== filter) {
    e.preventDefault()
    filter.select()
  }
})
list.addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
  e.preventDefault()
  const rows = [...list.querySelectorAll<HTMLElement>('button')]
  rows[rows.indexOf(document.activeElement as HTMLElement) + (e.key === 'ArrowDown' ? 1 : -1)]?.focus()
})
filter.addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowDown') return
  e.preventDefault()
  list.querySelector<HTMLElement>('button')?.focus()
})

start().catch((e: unknown) => {
  console.error(e instanceof Error ? e.stack : e)
  showMessage(h('p', { className: 'warning', role: 'alert' }, t('ui.error', { message: errorText(t, e) })))
})
