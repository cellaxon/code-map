import cytoscape, { type Core, type ElementDefinition, type EventObject, type NodeSingular, type StylesheetJson } from 'cytoscape'
import dagre from 'cytoscape-dagre'
import type { Flow, FlowEdge, FlowNode, NodeKind } from '../core/types'
import type { Translate } from '../shared/messages'

cytoscape.use(dagre)

/** Colour variable for each kind; related kinds share one. */
const COLOR: Record<NodeKind, string> = {
  endpoint: '--endpoint',
  controller: '--controller',
  service: '--service',
  component: '--service',
  class: '--service',
  dao: '--data',
  mapper: '--data',
  repository: '--data',
  sql: '--sql',
  dto: '--dto',
  entity: '--dto',
  unknown: '--unknown',
}
const READABLE_ZOOM = 0.7
const cut = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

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
  onEdge: (e: FlowEdge) => void
  onViewChange: () => void
}

/** The path of one endpoint on a 2D canvas, laid out in layers. Drag pans, the wheel zooms. */
export class GraphView {
  direction: Direction = 'LR'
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
    this.cy.on('tap', 'node', (e: EventObject) => o.onNode((e.target as NodeSingular).data('node') as FlowNode))
    this.cy.on('tap', 'edge', (e: EventObject) => o.onEdge((e.target as NodeSingular).data('edge') as FlowEdge))
    this.cy.on('viewport dragfree', () => o.onViewChange())
    this.cy.on('dragfree', 'node', () => this.remember())
    this.panWithMiddleButton(o.container)
  }

  show(id: string, flow: Flow, view?: View): void {
    const elements = this.elements(flow)
    this.key = id
    this.cy.batch(() => {
      this.cy.elements().remove()
      this.cy.add(elements)
    })
    this.layout()
    if (view) this.cy.viewport(view)
    else this.fit()
  }

  clear(): void {
    this.cy.elements().remove()
  }

  select(node: string): void {
    this.cy.$(':selected').unselect()
    this.cy.getElementById(node).select()
  }

  turn(): void {
    this.direction = this.direction === 'LR' ? 'TB' : 'LR'
    this.restyle()
    this.layout()
    this.fit()
  }

  restyle(): void {
    this.cy.style(this.style())
  }

  /** Opening a file beside the map takes away half of its width: keep the selected node in sight. */
  resize(): void {
    this.cy.resize()
    const selected = this.cy.nodes(':selected')
    if (!selected.nonempty()) return
    const b = selected.renderedBoundingBox()
    if (b.x1 < 0 || b.y1 < 0 || b.x2 > this.cy.width() || b.y2 > this.cy.height()) this.cy.center(selected)
  }

  view(): View {
    return { zoom: this.cy.zoom(), pan: { ...this.cy.pan() } }
  }

  fit(): void {
    this.cy.fit(undefined, 24)
    if (this.cy.zoom() > 1) {
      this.cy.zoom(1)
      this.cy.center()
    }
    // A long path would shrink until its text is unreadable: keep it readable and start at the endpoint.
    if (this.cy.zoom() < READABLE_ZOOM) {
      this.cy.zoom(1)
      const b = this.cy.nodes('[kind="endpoint"]').boundingBox()
      this.cy.pan(this.direction === 'LR' ? { x: 24 - b.x1, y: this.cy.height() / 2 - (b.y1 + b.y2) / 2 } : { x: this.cy.width() / 2 - (b.x1 + b.x2) / 2, y: 24 - b.y1 })
    }
  }

  private layout(): void {
    const key = `${this.direction} ${this.key}`
    const saved = this.positions.get(key)
    if (saved && this.cy.nodes().toArray().every((n) => n.id() in saved)) {
      this.cy.nodes().positions((n) => saved[n.id()] ?? { x: 0, y: 0 })
      return
    }
    const options = { name: 'dagre', rankDir: this.direction, nodeSep: 14, rankSep: 46, edgeSep: 8, animate: false, fit: false }
    this.cy.layout(options).run()
    this.remember()
  }

  private remember(): void {
    this.positions.set(`${this.direction} ${this.key}`, Object.fromEntries(this.cy.nodes().map((n) => [n.id(), { ...n.position() }])))
  }

  private elements(flow: Flow): ElementDefinition[] {
    const { t } = this.o
    const called = new Set(flow.edges.filter((e) => !e.io).map((e) => e.to))
    // A type that is both the request body and a stored entity keeps one position: drop its request edge.
    const edges = flow.edges.filter((e) => !(e.io === 'request' && called.has(e.from)))
    return [
      ...flow.nodes.map((n): ElementDefinition => {
        const second = [n.op && n.op !== 'unknown' && t(`op.${n.op}`), n.io && t(`io.${n.io}`), describe(t, n)].filter(Boolean).join(' · ')
        return {
          group: 'nodes',
          data: { id: n.id, kind: n.kind, op: n.op, uncertain: !!n.uncertain, stale: !!n.stale, added: !!n.source, text: cut(n.label, 30) + (second ? `\n${cut(second, 31)}` : ''), node: n },
        }
      }),
      ...edges.map(
        (e, i): ElementDefinition => ({
          group: 'edges',
          data: { id: `e${i}`, source: e.from, target: e.to, uncertain: !!e.uncertain, io: !!e.io, added: !!e.source, confirmed: !!e.confirmed, stale: !!e.stale, edge: e },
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
          width: 210,
          height: 46,
          'background-color': css('--node'),
          'border-width': 2,
          'border-color': css('--line'),
          label: 'data(text)',
          color: css('--text'),
          'font-size': 12.5,
          'font-family': computed.fontFamily || 'sans-serif',
          'text-wrap': 'wrap',
          'text-valign': 'center',
          'text-halign': 'center',
          'line-height': 1.35,
          'min-zoomed-font-size': 6,
        },
      },
      ...Object.entries(COLOR).map(([kind, color]) => ({ selector: `node[kind="${kind}"]`, style: { 'border-color': css(color) } })),
      { selector: 'node[?uncertain]', style: { 'border-style': 'dashed' } },
      { selector: 'node[op="write"]', style: { 'background-color': css('--write') } },
      { selector: 'node[?added]', style: { 'border-style': 'double', 'border-width': 5, 'border-color': css('--accent') } },
      { selector: 'node[?stale]', style: { 'border-color': css('--data') } },
      { selector: 'node:selected', style: { 'border-width': 4, 'overlay-opacity': 0 } },
      {
        selector: 'edge',
        style: {
          width: 1.4,
          ...line('--muted'),
          'target-arrow-shape': 'triangle',
          'arrow-scale': 0.8,
          'curve-style': 'taxi',
          'taxi-direction': this.direction === 'LR' ? 'horizontal' : 'vertical',
          'taxi-turn': '50%',
          opacity: 0.8,
        },
      },
      { selector: 'edge[?uncertain]', style: { 'line-style': 'dashed', ...line('--sql') } },
      { selector: 'edge[?io]', style: { 'line-style': 'dotted' } },
      { selector: 'edge[?added]', style: { width: 2.8, ...line('--accent'), opacity: 1 } },
      { selector: 'edge[?confirmed]', style: { width: 1.6 } },
      { selector: 'edge[?stale]', style: { 'line-style': 'dashed', ...line('--data') } },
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

/** The remark on a node, or what it belongs to when there is none. */
export function describe(t: Translate, n: FlowNode): string {
  if (n.note === 'entity') return n.sub ? t('table', { name: n.sub }) : t('note.entity')
  return n.note ? t(`note.${n.note}`) : (n.sub ?? '')
}
