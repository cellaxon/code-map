import { MIN_MAP, type Layout } from '../shared/layout'
import type { Translate } from '../shared/messages'
import { h, icon, onDrag } from './dom'
import { PADDING, scaleTo, sizeOn, toMap, toSmall, type Box, type Overview, type Point, type Scale } from './overview'

export interface MinimapOptions {
  t: Translate
  layout: Layout
  overview: () => Overview | undefined
  /** Shows this place in the middle of the map. */
  onMove: (to: Point) => void
  /** Zooms around a place, which is brought into view first. */
  onZoom: (factor: number, at?: Point) => void
  onPan: (by: Point) => void
  /** The size was changed. */
  onDone: () => void
}

const KEY_STEP = 16
/** More lines than this only make a blot. */
const MOST_LINES = 800

const contains = (b: Box, p: Point): boolean => p.x >= b.x1 && p.x <= b.x2 && p.y >= b.y1 && p.y <= b.y2

/** The whole path in small. Drag to move the map, turn the wheel to zoom, and drag the corner to change the size. */
export class Minimap {
  readonly element: HTMLElement
  private readonly canvas = h('canvas')
  private readonly pen = this.canvas.getContext('2d')
  private frame = 0
  private size: { width: number; height: number } | undefined

  constructor(private readonly o: MinimapOptions) {
    const { t } = o
    const grip = h('button', { id: 'minimap-grip', title: t('ui.mapResize') }, icon('grip'))
    grip.setAttribute('aria-label', t('ui.mapResize'))
    this.element = h('div', { id: 'minimap', hidden: true }, this.canvas, grip)
    this.canvas.tabIndex = 0
    this.canvas.title = t('ui.map')
    this.canvas.setAttribute('role', 'application')
    this.canvas.setAttribute('aria-label', t('ui.map'))
    this.moveByPointer()
    this.canvas.addEventListener('keydown', (e) => this.onKey(e))
    this.canvas.addEventListener('wheel', (e) => {
      e.preventDefault()
      const at = this.placeOf(e)
      // Lines and pages are what some mice count in.
      if (at) o.onZoom(1.0015 ** -(e.deltaY * (e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1)), at)
    }, { passive: false })
    this.resizeByGrip(grip)
  }

  get isShown(): boolean {
    return !!this.size
  }

  /** Takes over the layout and the space there is. */
  apply(): void {
    const stage = this.element.parentElement
    this.size = stage ? sizeOn({ width: stage.clientWidth, height: stage.clientHeight }, this.o.layout) : undefined
    this.element.hidden = !this.size
    if (!this.size) return
    this.element.style.setProperty('width', `${this.size.width}px`)
    this.element.style.setProperty('height', `${this.size.height}px`)
    this.draw()
  }

  /** The corner of the map that it takes, with the buttons below it. */
  covers(): { width: number; height: number } | undefined {
    const { element, size } = this
    if (!size || !element.offsetParent) return undefined
    return { width: element.offsetParent.clientWidth - element.offsetLeft + PADDING, height: element.offsetParent.clientHeight - element.offsetTop + PADDING }
  }

  /** Draws in the next frame, however often it is asked to. */
  draw(): void {
    if (!this.size || this.frame) return
    this.frame = requestAnimationFrame(() => {
      this.frame = 0
      this.paint()
    })
  }

  private paint(): void {
    const { pen, canvas } = this
    const o = this.o.overview()
    if (!pen || !this.size) return
    const { clientWidth: width, clientHeight: height } = canvas
    const dense = devicePixelRatio || 1
    canvas.width = Math.round(width * dense)
    canvas.height = Math.round(height * dense)
    if (!o) return
    const s = scaleTo(o.box, width, height)
    pen.setTransform(dense, 0, 0, dense, 0, 0)
    if (o.lines.length <= MOST_LINES) this.paintLines(pen, o, s)
    for (const n of o.nodes) {
      const [from, to] = [toSmall({ x: n.box.x1, y: n.box.y1 }, s), toSmall({ x: n.box.x2, y: n.box.y2 }, s)]
      const [w, tall] = [Math.max(2, to.x - from.x), Math.max(1.5, to.y - from.y)]
      pen.globalAlpha = n.dim && !n.halo ? 0.35 : 1
      if (n.halo) {
        pen.fillStyle = n.halo
        pen.fillRect(from.x - 2, from.y - 2, w + 4, tall + 4)
      }
      pen.fillStyle = n.color
      pen.fillRect(from.x, from.y, w, tall)
    }
    // What the map does not show lies in the shade.
    const [a, b] = [toSmall({ x: o.view.x1, y: o.view.y1 }, s), toSmall({ x: o.view.x2, y: o.view.y2 }, s)]
    pen.globalAlpha = 0.55
    pen.fillStyle = o.colors.panel
    pen.beginPath()
    pen.rect(0, 0, width, height)
    pen.rect(a.x, a.y, b.x - a.x, b.y - a.y)
    pen.fill('evenodd')
    pen.globalAlpha = 1
    pen.strokeStyle = o.colors.view
    pen.lineWidth = 1.5
    // Where the map shows more than the path, the frame stays at the edge.
    const [x1, y1, x2, y2] = [Math.max(1, a.x), Math.max(1, a.y), Math.min(width - 1, b.x), Math.min(height - 1, b.y)]
    if (x2 > x1 && y2 > y1) pen.strokeRect(x1, y1, x2 - x1, y2 - y1)
  }

  private paintLines(pen: CanvasRenderingContext2D, o: Overview, s: Scale): void {
    pen.globalAlpha = 0.6
    pen.strokeStyle = o.colors.line
    pen.lineWidth = 0.7
    pen.beginPath()
    for (const line of o.lines) {
      const [from, to] = [toSmall(line.from, s), toSmall(line.to, s)]
      pen.moveTo(from.x, from.y)
      if (o.across) {
        pen.lineTo((from.x + to.x) / 2, from.y)
        pen.lineTo((from.x + to.x) / 2, to.y)
      } else {
        pen.lineTo(from.x, (from.y + to.y) / 2)
        pen.lineTo(to.x, (from.y + to.y) / 2)
      }
      pen.lineTo(to.x, to.y)
    }
    pen.stroke()
  }

  /** Where on the map the pointer is. */
  private placeOf(e: MouseEvent): Point | undefined {
    const o = this.o.overview()
    if (!o) return undefined
    const { left, top } = this.canvas.getBoundingClientRect()
    return toMap({ x: e.clientX - left, y: e.clientY - top }, scaleTo(o.box, this.canvas.clientWidth, this.canvas.clientHeight))
  }

  /** Beside the frame, the map goes there at once. The frame itself is dragged from where it was taken. */
  private moveByPointer(): void {
    onDrag(this.canvas, (down) => {
      const [at, view] = [this.placeOf(down), this.o.overview()?.view]
      if (!at || !view) return undefined
      const middle = { x: (view.x1 + view.x2) / 2, y: (view.y1 + view.y2) / 2 }
      const taken = contains(view, at) ? { x: at.x - middle.x, y: at.y - middle.y } : { x: 0, y: 0 }
      const move = (e: MouseEvent): void => {
        const to = this.placeOf(e)
        if (to) this.o.onMove({ x: to.x - taken.x, y: to.y - taken.y })
      }
      if (!contains(view, at)) move(down)
      return { move }
    })
  }

  private onKey(e: KeyboardEvent): void {
    const by: Record<string, Point> = { ArrowLeft: { x: 60, y: 0 }, ArrowRight: { x: -60, y: 0 }, ArrowUp: { x: 0, y: 60 }, ArrowDown: { x: 0, y: -60 } }
    const pan = by[e.key]
    if (pan) this.o.onPan(pan)
    else if (e.key === '+' || e.key === '=') this.o.onZoom(1.25)
    else if (e.key === '-') this.o.onZoom(0.8)
    else return
    e.preventDefault()
  }

  // --- size --------------------------------------------------------------------------------------------------

  private resizeByGrip(grip: HTMLElement): void {
    const { layout, onDone } = this.o
    onDrag(grip, (down) => {
      const start = this.size
      if (!start) return undefined
      return {
        move: (e) => this.resize(start.width + down.clientX - e.clientX, start.height + down.clientY - e.clientY),
        end: () => {
          if (this.size?.width !== start.width || this.size.height !== start.height) onDone()
        },
      }
    })
    grip.addEventListener('dblclick', () => {
      delete layout.mapWidth
      delete layout.mapHeight
      this.apply()
      onDone()
    })
    grip.addEventListener('keydown', (e) => {
      const [x, y] = { ArrowLeft: [KEY_STEP, 0], ArrowRight: [-KEY_STEP, 0], ArrowUp: [0, KEY_STEP], ArrowDown: [0, -KEY_STEP] }[e.key] ?? []
      if (x === undefined || y === undefined || !this.size) return
      e.preventDefault()
      this.resize(this.size.width + x, this.size.height + y)
      onDone()
    })
  }

  private resize(width: number, height: number): void {
    const { layout } = this.o
    layout.mapWidth = Math.max(MIN_MAP.width, Math.round(width))
    layout.mapHeight = Math.max(MIN_MAP.height, Math.round(height))
    this.apply()
    // Not more than what fits, or dragging back would first do nothing.
    if (this.size) Object.assign(layout, { mapWidth: Math.max(MIN_MAP.width, this.size.width), mapHeight: Math.max(MIN_MAP.height, this.size.height) })
  }
}
