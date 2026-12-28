import cytoscape, { type Core, type ElementDefinition, type EdgeSingular, type EventObject, type NodeSingular } from 'cytoscape'
import dagre from 'cytoscape-dagre'
import type { Flow, FlowEdge, FlowNode, Marks } from '../core/types'
import type { Translate } from '../shared/messages'
import { Folding, type Beyond } from './folding'
import { BUTTON, COLOR, FONT_SIZE, graphStyle, HEIGHT, TEXT_WIDTH, WIDTH, type Direction } from './graph-style'
import type { Box, Overview, Point } from './overview'
import { around, besides, type Place } from './route'

cytoscape.use(dagre)

const READABLE_ZOOM = 0.7
/** Around the whole path. */
const MARGIN = 24
/** Paths with more nodes than this fit in neither direction, so the other one is not tried. */
const LARGE = 60
/** Paths with more nodes than this are folded at first, until about as many are left as `OPEN`. */
const FOLDED_FROM = 100
const OPEN = 40
/** More than this at once would take too long to lay out. */
const MOST = 600
/** Shortens text to the width of a node. Of "Class.method" the class is shortened first: the method tells more. */
function fitter(font: string, width = TEXT_WIDTH): (text: string) => string {
  const pen = document.createElement('canvas').getContext('2d')
  if (!pen) return (s) => s
  pen.font = `${FONT_SIZE}px ${font}`
  const fits = (s: string): boolean => pen.measureText(s).width <= width
  const shorten = (s: string, rest: string): string | undefined => {
    for (let n = s.length - 1; n >= 4; n--) if (fits(`${s.slice(0, n)}…${rest}`)) return `${s.slice(0, n)}…${rest}`
    return undefined
  }
  return (text) => {
    if (fits(text)) return text
    const dot = /^[\w$]+\.[\w$]+$/.test(text) ? text.indexOf('.') : -1
    return (dot > 0 && shorten(text.slice(0, dot), text.slice(dot))) || (shorten(text, '') ?? text)
  }
}

export type { Direction }
export interface View {
  zoom: number
  pan: Point
}

export interface GraphOptions {
  container: HTMLElement
  t: Translate
  onNode: (n: FlowNode) => void
  /** The keyboard moved to this node. */
  onFocus: (n: FlowNode) => void
  onEdge: (e: FlowEdge) => void
  /** What comes after this node was folded or unfolded. */
  onFold: (id: string) => void
  onViewChange: () => void
  /** The map was drawn. */
  onDraw: () => void
  /** The size of what lies over the lower right corner of the map. */
  corner: () => { width: number; height: number } | undefined
}

/** The path of one endpoint on a 2D canvas, laid out in layers. Drag pans, the wheel zooms. */
export class GraphView {
  direction: Direction = 'LR'
  /** The user has chosen the direction. Until then each path takes the one in which it can be read as a whole. */
  turned = false
  private cy: Core
  private key = ''
  /** The colours of the theme, by the name of their variable. */
  private readonly colors = new Map<string, string>()
  private folding = new Folding({ nodes: [], edges: [] })
  private marks: Marks = { changed: [], near: [] }
  private hits: ReadonlySet<string> = new Set()
  /** What is folded, for each endpoint that was shown. */
  private readonly folds = new Map<string, Set<string>>()
  /** Layout is the slow step for large paths, so positions are kept per endpoint and direction. */
  private readonly positions = new Map<string, Record<string, Point>>()

  constructor(private readonly o: GraphOptions) {
    this.cy = cytoscape({
      container: o.container,
      minZoom: 0.15,
      maxZoom: 2,
      boxSelectionEnabled: false,
      textureOnViewport: true,
      style: graphStyle(this.direction),
      layout: { name: 'preset' },
    })
    this.cy.on('tap', 'node', (e: EventObject) => {
      const node = e.target as NodeSingular
      if (this.onButton(e)) return this.fold(node.id())
      this.select(node.id())
      o.onNode(node.data('node') as FlowNode)
    })
    this.cy.on('tap', 'edge', (e: EventObject) => o.onEdge((e.target as NodeSingular).data('edge') as FlowEdge))
    this.cy.on('mousemove', (e: EventObject) => {
      const over = this.onButton(e)
      o.container.classList.toggle('on-button', over)
      o.container.title = over ? o.t((e.target as NodeSingular).data('folded') ? 'ui.unfold' : 'ui.fold') : ''
    })
    this.cy.on('mouseover mouseout', 'node', (e: EventObject) => void (e.target as NodeSingular).toggleClass('over', e.type === 'mouseover'))
    this.cy.on('render', () => o.onDraw())
    this.cy.on('viewport dragfree', () => o.onViewChange())
    this.cy.on('dragfree', 'node', () => {
      this.remember()
      this.route()
    })
    this.cy.on('tap', (e: EventObject) => {
      if (e.target === this.cy) this.cy.elements().removeClass('dim')
    })
    o.container.addEventListener('keydown', (e) => this.onKey(e))
    this.panWithMiddleButton(o.container)
  }

  /** Without `marks` nothing is marked as changed. A `view` belongs to the path as it was shown before. */
  show(id: string, flow: Flow, marks: Marks = { changed: [], near: [] }, view?: View): void {
    this.key = id
    this.marks = marks
    const known = this.folds.get(id)
    this.folding = new Folding(flow, known)
    this.folds.set(id, this.folding.folded)
    if (!known && flow.nodes.length > FOLDED_FROM) this.folding.open(OPEN)
    for (const node of marks.changed) this.folding.reveal(node)
    this.draw()
    if (view || this.turned) this.layout()
    else this.chooseDirection()
    if (view) this.cy.viewport(view)
    else this.fit()
  }

  /** Before anything is shown. */
  restore(direction: Direction, turned: boolean, id?: string, folded?: readonly string[]): void {
    this.turned = turned
    this.face(direction)
    if (id && folded) this.folds.set(id, new Set(folded))
  }

  private draw(): void {
    const elements = this.elements()
    this.cy.batch(() => {
      this.cy.elements().remove()
      this.cy.add(elements)
    })
  }

  // --- folding ---------------------------------------------------------------------------------------------

  /** The path as it is shown. */
  shown(): Flow {
    return this.folding.shown()
  }

  get folded(): string[] {
    return [...this.folding.folded]
  }

  /** What comes after a step that can be folded, and whether it is. */
  foldingOf(id: string): (Beyond & { folded: boolean }) | undefined {
    return this.folding.canFold(id) ? { ...this.folding.beyond(id), folded: this.folding.folded.has(id) } : undefined
  }

  /** Folds what comes after a step, or shows it again. The step stays where it is on the screen. */
  fold(id: string): void {
    if (!this.folding.canFold(id)) return
    this.redraw(id, () => this.folding.toggle(id))
    this.select(id)
    this.o.onFold(id)
  }

  /** Folds all but the first steps, or unfolds everything if anything is folded. */
  foldAll(): void {
    if (this.folding.folded.size) this.folding.open(MOST)
    else this.folding.open(0)
    const selected = this.cy.nodes(':selected').first().id() as string | undefined
    this.draw()
    this.layout()
    this.fit()
    const id = selected && this.cy.getElementById(selected).nonempty() ? selected : this.cy.nodes('[kind != "endpoint"]').first().id()
    this.select(id)
    this.o.onFold(id)
  }

  private redraw(anchor: string, change: () => void): void {
    const before = this.cy.getElementById(anchor).renderedPosition() as Point | undefined
    change()
    this.draw()
    this.layout()
    const after = this.cy.getElementById(anchor).renderedPosition() as Point | undefined
    if (before && after) this.cy.panBy({ x: before.x - after.x, y: before.y - after.y })
  }

  /** Whether the pointer is on the button of a node that folds what comes after it. */
  private onButton(e: EventObject): boolean {
    if (e.target === this.cy || !(e.target as NodeSingular).isNode() || !(e.target as NodeSingular).data('foldable')) return false
    return e.position.x > (e.target as NodeSingular).position('x') + WIDTH / 2 - BUTTON - 12
  }

  // --- found steps -----------------------------------------------------------------------------------------

  /** Marks steps, and those that hide one of them. */
  mark(hits: ReadonlySet<string>): void {
    if (!hits.size && !this.hits.size) return
    this.hits = hits
    this.cy.batch(() => {
      for (const n of this.cy.nodes().toArray() as NodeSingular[]) n.data(this.found(n.id()))
    })
  }

  private found(id: string): { hit: boolean; hitAfter: boolean } {
    const hit = this.hits.has(id)
    return { hit, hitAfter: !hit && this.folding.hides(id, this.hits) }
  }

  /** Brings the first of the marked steps into view, unless one is there already. */
  bring(): void {
    const marked = this.cy.nodes('[?hit], [?hitAfter]')
    if (marked.nonempty() && !marked.toArray().some((n) => this.inView(n as NodeSingular))) this.cy.center(marked.first())
  }

  // ---------------------------------------------------------------------------------------------------------

  private face(direction: Direction): void {
    if (direction === this.direction) return
    this.direction = direction
    this.restyle()
  }

  /** From left to right, unless only from top to bottom the end of the path, the data, is in sight. */
  private chooseDirection(): void {
    this.face('LR')
    this.layout()
    if (this.fits(1) || this.cy.nodes().length > LARGE) return
    this.face('TB')
    this.layout()
    // Some branches may be out of sight, as long as the others lead to their end.
    if (this.fits(2)) return
    this.face('LR')
    this.layout()
  }

  /** Whether the path can be shown with text that can be read, if it may be so many times as wide as the view. */
  private fits(widths: number): boolean {
    const { w, h } = this.cy.elements().boundingBox()
    return Math.min((widths * this.cy.width() - 2 * MARGIN) / w, (this.cy.height() - 2 * MARGIN) / h) >= READABLE_ZOOM
  }

  /** Selects a node, brings it into view, unfolding the way to it, and fades what is neither before nor after it. */
  select(id: string): void {
    if (this.cy.getElementById(id).empty()) {
      const anchor = this.cy.nodes(':selected').first()
      this.redraw(anchor.nonempty() ? anchor.id() : this.key, () => this.folding.reveal(id))
    }
    const node = this.cy.getElementById(id)
    this.cy.batch(() => {
      this.cy.$(':selected').unselect()
      node.select()
      this.cy.elements().removeClass('dim')
      if (node.nonempty()) this.cy.elements().not(node.union(node.predecessors()).union(node.successors())).addClass('dim')
    })
    this.reveal()
  }

  zoomBy(factor: number): void {
    this.cy.zoom({ level: this.cy.zoom() * factor, renderedPosition: { x: this.cy.width() / 2, y: this.cy.height() / 2 } })
  }

  // --- seen from the minimap --------------------------------------------------------------------------------

  /** Nothing while no path is shown. */
  overview(): Overview | undefined {
    const nodes = this.cy.nodes().toArray() as NodeSingular[]
    if (!nodes.length) return undefined
    const css = (name: string): string => this.color(name)
    const boxOf = ({ x, y }: Point): Box => ({ x1: x - WIDTH / 2, y1: y - HEIGHT / 2, x2: x + WIDTH / 2, y2: y + HEIGHT / 2 })
    const shapes = nodes.map((n) => {
      const d = n.data() as Record<'changed' | 'near' | 'hit' | 'hitAfter', boolean> & { kind: FlowNode['kind'] }
      const halo = n.selected() || d.hit || d.hitAfter ? css('--accent') : d.changed || d.near ? css('--changed') : undefined
      return { box: boxOf(n.position()), color: css(COLOR[d.kind]), dim: n.hasClass('dim'), ...(halo ? { halo } : {}) }
    })
    const box = shapes.reduce<Box>((b, n) => ({ x1: Math.min(b.x1, n.box.x1), y1: Math.min(b.y1, n.box.y1), x2: Math.max(b.x2, n.box.x2), y2: Math.max(b.y2, n.box.y2) }), { x1: Infinity, y1: Infinity, x2: -Infinity, y2: -Infinity })
    const { x1, y1, x2, y2 } = this.cy.extent()
    const lines = this.cy.edges().toArray().map((e) => ({ from: { ...(e as EdgeSingular).source().position() }, to: { ...(e as EdgeSingular).target().position() } }))
    return { nodes: shapes, lines, box, view: { x1, y1, x2, y2 }, colors: { line: css('--edge'), panel: css('--panel'), view: css('--accent') }, across: this.direction === 'LR' }
  }

  private color(name: string): string {
    let value = this.colors.get(name)
    if (value === undefined) this.colors.set(name, (value = getComputedStyle(document.body).getPropertyValue(name).trim()))
    return value
  }

  /** Shows a place in the middle, but never so far out that no step is in sight. */
  moveTo(p: Point): void {
    const box = this.overview()?.box
    if (!box) return
    const zoom = this.cy.zoom()
    const [w, h] = [this.cy.width() / 2, this.cy.height() / 2]
    const within = (at: number, from: number, to: number, half: number, size: number): number => Math.max(from + size - half, Math.min(to - size + half, at))
    const to = { x: within(p.x, box.x1, box.x2, w / zoom, WIDTH), y: within(p.y, box.y1, box.y2, h / zoom, HEIGHT) }
    this.cy.pan({ x: w - to.x * zoom, y: h - to.y * zoom })
  }

  /** Zooms around a place, which moves into the middle when it is not in sight. */
  zoomAt(factor: number, at?: Point): void {
    if (!at) return this.zoomBy(factor)
    const { x1, y1, x2, y2 } = this.cy.extent()
    if (at.x < x1 || at.x > x2 || at.y < y1 || at.y > y2) this.moveTo(at)
    this.cy.zoom({ level: this.cy.zoom() * factor, position: at })
  }

  panBy(by: Point): void {
    this.cy.panBy(by)
  }

  /** Moves a path that is in sight as a whole out from under the minimap, as far as there is room beside it. */
  private clearCorner(): void {
    const corner = this.o.corner()
    if (!corner) return
    const [left, top] = [this.cy.width() - corner.width, this.cy.height() - corner.height]
    const covered = this.cy.nodes().toArray().map((n) => (n as NodeSingular).renderedBoundingBox()).filter((b) => b.x2 > left && b.y2 > top)
    if (!covered.length) return
    const all = this.cy.nodes().renderedBoundingBox()
    const [x, y] = [Math.max(...covered.map((b) => b.x2)) - left, Math.max(...covered.map((b) => b.y2)) - top]
    const [roomX, roomY] = [all.x1 - MARGIN / 2, all.y1 - MARGIN / 2]
    if (x <= roomX && (x <= y || y > roomY)) this.cy.panBy({ x: -x, y: 0 })
    else if (y <= roomY) this.cy.panBy({ x: 0, y: -y })
  }

  // ---------------------------------------------------------------------------------------------------------

  /** Arrows along the path go to the next or previous step, the others to neighbours in the same step. */
  private onKey(e: KeyboardEvent): void {
    const node = this.cy.nodes(':selected').first() as NodeSingular
    if (node.empty()) return
    if (e.key === 'Enter') return this.o.onNode(node.data('node') as FlowNode)
    if (e.key === ' ') {
      e.preventDefault()
      return this.fold(node.id())
    }
    const [main, side] = this.direction === 'LR' ? (['x', 'y'] as const) : (['y', 'x'] as const)
    const [ahead, behind, after, before] = this.direction === 'LR' ? ['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp'] : ['ArrowDown', 'ArrowUp', 'ArrowRight', 'ArrowLeft']
    const from = node.position()
    const nearest = (nodes: NodeSingular[]): NodeSingular | undefined => nodes.toSorted((a, b) => Math.abs(a.position(side) - from[side]) - Math.abs(b.position(side) - from[side]))[0]
    const beside = (sign: number): NodeSingular[] => this.cy.nodes().toArray().filter((n) => Math.abs(n.position(main) - from[main]) < 5 && (n.position(side) - from[side]) * sign > 0) as NodeSingular[]
    let target: NodeSingular | undefined
    if (e.key === ahead) target = nearest(node.outgoers('node').toArray() as NodeSingular[])
    else if (e.key === behind) target = nearest(node.incomers('node').toArray() as NodeSingular[])
    else if (e.key === after) target = nearest(beside(1))
    else if (e.key === before) target = nearest(beside(-1))
    else return
    e.preventDefault()
    if (!target) return
    this.select(target.id())
    this.o.onFocus(target.data('node') as FlowNode)
  }

  turn(): void {
    this.turned = true
    this.face(this.direction === 'LR' ? 'TB' : 'LR')
    this.layout()
    this.fit()
  }

  restyle(): void {
    this.colors.clear()
    this.cy.style(graphStyle(this.direction))
  }

  /** Opening a file beside the map takes away half of its width: keep the selected node in sight. */
  resize(): void {
    this.cy.resize()
    this.reveal()
  }

  private reveal(): void {
    const selected = this.cy.nodes(':selected').first() as NodeSingular
    if (selected.nonempty() && !this.inView(selected)) this.cy.center(selected)
  }

  private inView(node: NodeSingular): boolean {
    const b = node.renderedBoundingBox()
    return b.x1 >= 0 && b.y1 >= 0 && b.x2 <= this.cy.width() && b.y2 <= this.cy.height()
  }

  view(): View {
    return { zoom: this.cy.zoom(), pan: { ...this.cy.pan() } }
  }

  /** Shows the whole path if it stays readable, or, with `whole`, in any case. */
  fit(whole = false): void {
    this.cy.fit(undefined, MARGIN)
    if (this.cy.zoom() > 1) {
      this.cy.zoom(1)
      this.cy.center()
    }
    // A long path would shrink until its text is unreadable: keep it readable and start at the endpoint.
    if (!whole && this.cy.zoom() < READABLE_ZOOM) {
      this.cy.zoom(1)
      const b = this.cy.nodes('[kind="endpoint"]').boundingBox()
      this.cy.pan(this.direction === 'LR' ? { x: MARGIN - b.x1, y: this.cy.height() / 2 - (b.y1 + b.y2) / 2 } : { x: this.cy.width() / 2 - (b.x1 + b.x2) / 2, y: MARGIN - b.y1 })
    } else this.clearCorner()
  }

  private layout(): void {
    this.place()
    this.route()
  }

  /** Leads connections that skip a row around the steps between. */
  private route(): void {
    const across = this.direction === 'LR'
    const placeOf = ({ x, y }: Point): Place => (across ? { along: x, across: y } : { along: y, across: x })
    const pointOf = (p: Place): Point => (across ? { x: p.along, y: p.across } : { x: p.across, y: p.along })
    const size = across ? { along: WIDTH, across: HEIGHT } : { along: HEIGHT, across: WIDTH }
    const places = new Map(this.cy.nodes().map((n) => [n.id(), placeOf(n.position())]))
    this.cy.batch(() => {
      for (const e of this.cy.edges().toArray() as EdgeSingular[]) {
        const [from, to] = [e.source(), e.target()]
        const others = [...places].filter(([id]) => id !== from.id() && id !== to.id()).map(([, place]) => place)
        const corners = around(placeOf(from.position()), placeOf(to.position()), others, size)
        if (corners) e.data('corners', besides(from.position(), to.position(), corners.map(pointOf)))
        else e.removeData('corners')
      }
    })
  }

  /** Each way in which a path is folded has a layout of its own. */
  private get layoutKey(): string {
    return [this.direction, this.key, ...this.folded.toSorted()].join(' ')
  }

  private place(): void {
    const saved = this.positions.get(this.layoutKey)
    if (saved && this.cy.nodes().toArray().every((n) => n.id() in saved)) {
      this.cy.nodes().positions((n) => saved[n.id()] ?? { x: 0, y: 0 })
      return
    }
    const options = { name: 'dagre', rankDir: this.direction, nodeSep: 12, rankSep: 40, edgeSep: 6, animate: false, fit: false }
    this.cy.layout(options).run()
    this.remember()
  }

  private remember(): void {
    this.positions.set(this.layoutKey, Object.fromEntries(this.cy.nodes().map((n) => [n.id(), { ...n.position() }])))
  }

  private elements(): ElementDefinition[] {
    const { t } = this.o
    const flow = this.folding.shown()
    const [changed, near] = [new Set(this.marks.changed), new Set(this.marks.near)]
    const font = getComputedStyle(document.body).fontFamily
    const [fit, fitButton] = [fitter(font), fitter(font, TEXT_WIDTH - BUTTON)]
    const called = new Set(flow.edges.filter((e) => !e.io).map((e) => e.to))
    // A type that is both the request body and a stored entity keeps one position: drop its request edge.
    const edges = flow.edges.filter((e) => !(e.io === 'request' && called.has(e.from)))
    return [
      ...flow.nodes.map((n): ElementDefinition => {
        const folded = this.folding.folded.has(n.id)
        const remark = n.note || n.kind === 'sql' ? describe(t, n) : ''
        const op = n.op && n.op !== 'unknown' && t(`op.${n.op}`)
        // Its colour tells the kind of a folded step; there is only room for what is behind it.
        const parts = folded ? [op, summary(t, this.folding.beyond(n.id))] : [n.io ? t(`io.${n.io}`) : t(`kind.${n.kind}`), transaction(n), op, remark]
        const second = [changed.has(n.id) && t('changes.code.changed'), ...parts].filter(Boolean).join(' · ')
        const text = folded ? fitButton : fit
        return {
          group: 'nodes',
          data: { id: n.id, kind: n.kind, op: n.op, uncertain: !!n.uncertain, stale: !!n.stale, added: !!n.source, changed: changed.has(n.id), near: near.has(n.id) || (!changed.has(n.id) && this.folding.hides(n.id, changed)), ...this.found(n.id), foldable: this.folding.canFold(n.id), folded, text: `${text(n.label)}\n${text(second)}`, node: n },
        }
      }),
      ...edges.map(
        (e, i): ElementDefinition => ({
          group: 'edges',
          data: { id: `e${i}`, source: e.from, target: e.to, uncertain: !!e.uncertain, label: e.note === 'event' || e.note === 'eventSubtype' ? t('ui.event') : '', io: !!e.io, added: !!e.source, confirmed: !!e.confirmed, stale: !!e.stale, edge: e },
        }),
      ),
    ]
  }

  /** Also when the pointer starts on a node, where a left drag would move the node. */
  private panWithMiddleButton(box: HTMLElement): void {
    let last: Point | null = null
    box.addEventListener('mousedown', (e) => {
      if (e.button === 1) e.preventDefault() // no auto-scroll mode
    })
    box.addEventListener(
      'pointerdown',
      (e) => {
        if (e.button !== 1) return
        e.preventDefault()
        last = { x: e.clientX, y: e.clientY }
        box.setPointerCapture(e.pointerId)
        box.classList.add('panning')
      },
      true,
    )
    box.addEventListener(
      'pointermove',
      (e) => {
        if (!last) return
        this.cy.panBy({ x: e.clientX - last.x, y: e.clientY - last.y })
        last = { x: e.clientX, y: e.clientY }
      },
      true,
    )
    const end = (e: PointerEvent): void => {
      if (!last) return
      last = null
      box.releasePointerCapture(e.pointerId)
      box.classList.remove('panning')
    }
    box.addEventListener('pointerup', end, true)
    box.addEventListener('pointercancel', end, true)
    box.addEventListener('auxclick', (e) => {
      if (e.button === 1) e.preventDefault()
    })
  }
}

/** What is behind a folded step, in few words. */
export function summary(t: Translate, b: Beyond): string {
  const parts = [b.data && t('fold.data', { count: b.data }), b.writes && t('fold.writes', { count: b.writes }), b.external && t('fold.external', { count: b.external })].filter(Boolean)
  return parts.length ? parts.join(' · ') : t('fold.steps', { count: b.steps })
}

export const transaction = ({ tx }: Partial<FlowNode>): string => (tx === undefined ? '' : `@Transactional${tx ? `(${tx})` : ''}`)

/** The remark on a node, or what it belongs to when there is none. */
export function describe(t: Translate, n: FlowNode): string {
  if (n.note === 'entity') return n.sub ? t('table', { name: n.sub }) : t('note.entity')
  if (n.note === 'assumedTable') return `${t('table', { name: n.sub ?? '' })} (${t('note.assumedTable')})`
  if (n.kind === 'sql' && n.tables?.length) return n.tables.map((x) => x.name).join(', ')
  if (n.kind === 'external' && n.sub) return n.sub
  return n.note ? t(`note.${n.note}`) : (n.sub ?? '')
}
