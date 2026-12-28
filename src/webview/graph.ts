import cytoscape, { type Core, type ElementDefinition, type EdgeSingular, type EventObject, type NodeSingular, type StylesheetJson } from 'cytoscape'
import dagre from 'cytoscape-dagre'
import type { Flow, FlowEdge, FlowNode, Marks, NodeKind } from '../core/types'
import type { Translate } from '../shared/messages'
import { around, besides, type Place } from './route'

cytoscape.use(dagre)

/** Colour variable for each kind; related kinds share one. */
const COLOR: Record<NodeKind, string> = {
  endpoint: '--endpoint',
  controller: '--controller',
  handler: '--controller',
  service: '--service',
  component: '--service',
  class: '--service',
  function: '--service',
  dao: '--data',
  mapper: '--data',
  repository: '--data',
  sql: '--sql',
  external: '--external',
  dto: '--dto',
  entity: '--dto',
  table: '--dto',
  unknown: '--unknown',
  type: '--dto',
  module: '--service',
  constant: '--service',
}
const READABLE_ZOOM = 0.7
/** Around the whole path. */
const MARGIN = 24
/** Paths with more nodes than this fit in neither direction, so the other one is not tried. */
const LARGE = 60
const WIDTH = 204
const HEIGHT = 44
const FONT_SIZE = 12
/** Room for text beside the coloured strip. */
const TEXT_X = 14
const TEXT_WIDTH = WIDTH - TEXT_X - 8

/** Shortens text to the width of a node. Of "Class.method" the class is shortened first: the method tells more. */
function fitter(font: string): (text: string) => string {
  const pen = document.createElement('canvas').getContext('2d')
  if (!pen) return (s) => s
  pen.font = `${FONT_SIZE}px ${font}`
  const fits = (s: string): boolean => pen.measureText(s).width <= TEXT_WIDTH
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

type Point = { x: number; y: number }
export type Direction = 'LR' | 'TB'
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
  onViewChange: () => void
}

/** The path of one endpoint on a 2D canvas, laid out in layers. Drag pans, the wheel zooms. */
export class GraphView {
  direction: Direction = 'LR'
  /** The user has chosen the direction. Until then each path takes the one in which it can be read as a whole. */
  turned = false
  private cy: Core
  private key = ''
  /** Layout is the slow step for large paths, so positions are kept per endpoint and direction. */
  private readonly positions = new Map<string, Record<string, Point>>()

  constructor(private readonly o: GraphOptions) {
    this.cy = cytoscape({
      container: o.container,
      minZoom: 0.15,
      maxZoom: 2,
      boxSelectionEnabled: false,
      textureOnViewport: true,
      style: this.style(),
      layout: { name: 'preset' },
    })
    this.cy.on('tap', 'node', (e: EventObject) => {
      const node = e.target as NodeSingular
      this.select(node.id())
      o.onNode(node.data('node') as FlowNode)
    })
    this.cy.on('tap', 'edge', (e: EventObject) => o.onEdge((e.target as NodeSingular).data('edge') as FlowEdge))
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

  show(id: string, flow: Flow, marks?: Marks, view?: View): void {
    const elements = this.elements(flow, marks)
    this.key = id
    this.cy.batch(() => {
      this.cy.elements().remove()
      this.cy.add(elements)
    })
    if (view || this.turned) this.layout()
    else this.chooseDirection()
    if (view) this.cy.viewport(view)
    else this.fit()
  }

  /** Before anything is shown. */
  restore(direction: Direction, turned: boolean): void {
    this.turned = turned
    this.face(direction)
  }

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

  /** Selects a node, brings it into view and fades what is neither before nor after it. */
  select(id: string): void {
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

  /** Arrows along the path go to the next or previous step, the others to neighbours in the same step. */
  private onKey(e: KeyboardEvent): void {
    const node = this.cy.nodes(':selected').first() as NodeSingular
    if (node.empty()) return
    if (e.key === 'Enter') return this.o.onNode(node.data('node') as FlowNode)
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
    this.cy.style(this.style())
  }

  /** Opening a file beside the map takes away half of its width: keep the selected node in sight. */
  resize(): void {
    this.cy.resize()
    this.reveal()
  }

  private reveal(): void {
    const selected = this.cy.nodes(':selected')
    if (!selected.nonempty()) return
    const b = selected.renderedBoundingBox()
    if (b.x1 < 0 || b.y1 < 0 || b.x2 > this.cy.width() || b.y2 > this.cy.height()) this.cy.center(selected)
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
    }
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

  private place(): void {
    const key = `${this.direction} ${this.key}`
    const saved = this.positions.get(key)
    if (saved && this.cy.nodes().toArray().every((n) => n.id() in saved)) {
      this.cy.nodes().positions((n) => saved[n.id()] ?? { x: 0, y: 0 })
      return
    }
    const options = { name: 'dagre', rankDir: this.direction, nodeSep: 12, rankSep: 40, edgeSep: 6, animate: false, fit: false }
    this.cy.layout(options).run()
    this.remember()
  }

  private remember(): void {
    this.positions.set(`${this.direction} ${this.key}`, Object.fromEntries(this.cy.nodes().map((n) => [n.id(), { ...n.position() }])))
  }

  private elements(flow: Flow, marks: Marks = { changed: [], near: [] }): ElementDefinition[] {
    const { t } = this.o
    const [changed, near] = [new Set(marks.changed), new Set(marks.near)]
    const fit = fitter(getComputedStyle(document.body).fontFamily)
    const called = new Set(flow.edges.filter((e) => !e.io).map((e) => e.to))
    // A type that is both the request body and a stored entity keeps one position: drop its request edge.
    const edges = flow.edges.filter((e) => !(e.io === 'request' && called.has(e.from)))
    return [
      ...flow.nodes.map((n): ElementDefinition => {
        const remark = n.note || n.kind === 'sql' ? describe(t, n) : ''
        const second = [changed.has(n.id) && t('changes.code.changed'), n.io ? t(`io.${n.io}`) : t(`kind.${n.kind}`), transaction(n), n.op && n.op !== 'unknown' && t(`op.${n.op}`), remark].filter(Boolean).join(' · ')
        return {
          group: 'nodes',
          data: { id: n.id, kind: n.kind, op: n.op, uncertain: !!n.uncertain, stale: !!n.stale, added: !!n.source, changed: changed.has(n.id), near: near.has(n.id), text: `${fit(n.label)}\n${fit(second)}`, node: n },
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

  private style(): StylesheetJson {
    const computed = getComputedStyle(document.body)
    const css = (name: string): string => computed.getPropertyValue(name).trim()
    const line = (color: string) => ({ 'line-color': css(color), 'target-arrow-color': css(color) })
    return [
      {
        selector: 'node',
        style: {
          shape: 'round-rectangle',
          width: WIDTH,
          height: HEIGHT,
          'corner-radius': 7,
          'border-width': 1,
          'border-color': css('--node-line'),
          label: 'data(text)',
          color: css('--text'),
          'font-size': FONT_SIZE,
          'font-family': computed.fontFamily || 'sans-serif',
          'text-wrap': 'wrap',
          'text-valign': 'center',
          // Labels to the right of a node start at its edge; moved back by its width they are aligned left inside it.
          'text-halign': 'right',
          'text-margin-x': TEXT_X - WIDTH,
          'text-justification': 'left',
          'line-height': 1.35,
          'min-zoomed-font-size': 6,
          'background-fill': 'linear-gradient',
          'background-gradient-direction': 'to-right',
          'background-gradient-stop-positions': '0 2.5 2.5 100',
        },
      },
      // The coloured strip at the left tells the kind.
      ...Object.entries(COLOR).map(([kind, color]) => ({ selector: `node[kind="${kind}"]`, style: { 'background-gradient-stop-colors': `${css(color)} ${css(color)} ${css('--node')} ${css('--node')}` } })),
      { selector: 'node[?uncertain]', style: { 'border-style': 'dashed', 'border-width': 1.5, 'border-color': css('--doubt') } },
      { selector: 'node[?added]', style: { 'border-width': 2, 'border-color': css('--accent') } },
      { selector: 'node[?stale]', style: { 'border-color': css('--doubt') } },
      // A halo: the border already tells other things.
      { selector: 'node[?changed]', style: { 'underlay-color': css('--changed'), 'underlay-opacity': 0.75, 'underlay-padding': 4, 'underlay-shape': 'round-rectangle' } },
      { selector: 'node[?near]', style: { 'underlay-color': css('--changed'), 'underlay-opacity': 0.3, 'underlay-padding': 4, 'underlay-shape': 'round-rectangle' } },
      { selector: 'node:selected', style: { 'border-width': 2.5, 'border-style': 'solid', 'border-color': css('--accent') } },
      { selector: 'node:active, edge:active', style: { 'overlay-opacity': 0 } },
      {
        selector: 'edge',
        style: {
          width: 1.3,
          ...line('--edge'),
          'target-arrow-shape': 'triangle',
          'arrow-scale': 0.8,
          'curve-style': 'taxi',
          'taxi-direction': this.direction === 'LR' ? 'horizontal' : 'vertical',
          'taxi-turn': '50%',
        },
      },
      {
        selector: 'edge[corners]',
        style: {
          'curve-style': 'segments',
          'edge-distances': 'node-position',
          'segment-weights': (e: EdgeSingular) => e.data('corners').weights,
          'segment-distances': (e: EdgeSingular) => e.data('corners').distances,
        },
      },
      {
        selector: 'edge[label != ""]',
        style: { label: 'data(label)', 'font-size': FONT_SIZE - 2, 'font-family': computed.fontFamily || 'sans-serif', color: css('--muted'), 'text-background-color': css('--bg'), 'text-background-opacity': 1, 'text-background-padding': '2px' },
      },
      { selector: 'edge[?uncertain]', style: { 'line-style': 'dashed', ...line('--doubt') } },
      { selector: 'edge[?io]', style: { 'line-style': 'dotted' } },
      { selector: 'edge[?added]', style: { width: 2.6, ...line('--accent') } },
      { selector: 'edge[?confirmed]', style: { width: 1.6 } },
      { selector: 'edge[?stale]', style: { 'line-style': 'dashed', ...line('--doubt') } },
      { selector: '.dim', style: { opacity: 0.22 } },
      // The underlay would show through a faded node, and these are what one looks for.
      { selector: 'node.dim[?changed], node.dim[?near]', style: { opacity: 1 } },
    ] as StylesheetJson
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

export const transaction = ({ tx }: Partial<FlowNode>): string => (tx === undefined ? '' : `@Transactional${tx ? `(${tx})` : ''}`)

/** The remark on a node, or what it belongs to when there is none. */
export function describe(t: Translate, n: FlowNode): string {
  if (n.note === 'entity') return n.sub ? t('table', { name: n.sub }) : t('note.entity')
  if (n.note === 'assumedTable') return `${t('table', { name: n.sub ?? '' })} (${t('note.assumedTable')})`
  if (n.kind === 'sql' && n.tables?.length) return n.tables.map((x) => x.name).join(', ')
  if (n.kind === 'external' && n.sub) return n.sub
  return n.note ? t(`note.${n.note}`) : (n.sub ?? '')
}
