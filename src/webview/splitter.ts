import { MIN_SIZE, type Layout } from '../shared/layout'
import { h } from './dom'

const KEY_STEP = 24

/** The edge of the details, which sets their size: by dragging, or with the arrow keys. */
export class Splitter {
  readonly element: HTMLElement

  constructor(
    label: string,
    private readonly layout: Layout,
    private readonly onDone: () => void,
  ) {
    const e = (this.element = h('div', { id: 'splitter', tabIndex: 0, title: label }))
    e.setAttribute('role', 'separator')
    e.setAttribute('aria-label', label)
    e.addEventListener('pointerdown', (down) => {
      if (down.button !== 0) return
      e.setPointerCapture(down.pointerId)
      e.classList.add('dragging')
      const start = this.size
      const from = this.along(down)
      const move = (m: PointerEvent): void => this.set(start + from - this.along(m))
      e.addEventListener('pointermove', move)
      // Also comes after pointerup and pointercancel.
      e.addEventListener('lostpointercapture', () => {
        e.removeEventListener('pointermove', move)
        e.classList.remove('dragging')
        if (this.size !== start) this.onDone()
      }, { once: true })
    })
    e.addEventListener('dblclick', () => {
      delete this.layout[this.side]
      this.apply()
      this.onDone()
    })
    e.addEventListener('keydown', (k) => {
      const [grow, shrink] = this.side === 'width' ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown']
      if (k.key !== grow && k.key !== shrink) return
      k.preventDefault()
      this.set(this.size + (k.key === grow ? KEY_STEP : -KEY_STEP))
      this.onDone()
    })
    e.addEventListener('focus', () => this.describe())
  }

  /** Shows the sizes of the layout. */
  apply(): void {
    // Not on the document, whose style the map watches for changes of the theme.
    const style = this.element.parentElement?.style
    for (const side of ['width', 'height'] as const) {
      const value = this.layout[side]
      if (value) style?.setProperty(`--detail-${side}`, `${value}px`)
      else style?.removeProperty(`--detail-${side}`)
    }
    this.element.setAttribute('aria-orientation', this.side === 'width' ? 'vertical' : 'horizontal')
    this.describe()
  }

  private get side(): 'width' | 'height' {
    return this.layout.dock === 'right' ? 'width' : 'height'
  }

  /** As shown, which a small window may limit. */
  private get size(): number {
    return Math.round(this.element.parentElement?.getBoundingClientRect()[this.side] ?? 0)
  }

  private along(e: PointerEvent): number {
    return this.side === 'width' ? e.clientX : e.clientY
  }

  private set(size: number): void {
    this.layout[this.side] = Math.max(MIN_SIZE[this.side], Math.round(size))
    this.apply()
    // Not more than what fits, or dragging back would first do nothing.
    this.layout[this.side] = Math.max(MIN_SIZE[this.side], this.size)
  }

  private describe(): void {
    const whole = this.element.parentElement?.parentElement?.getBoundingClientRect()[this.side]
    if (whole) this.element.setAttribute('aria-valuenow', String(Math.round((100 * this.size) / whole)))
  }
}
