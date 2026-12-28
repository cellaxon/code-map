type Child = Node | string | false | null | undefined

/** Creates an element. Children are added as text, never as markup: names come from the analysed code. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<Omit<HTMLElementTagNameMap[K], 'style'>> = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = Object.assign(document.createElement(tag), props)
  el.append(...children.filter((c): c is Node | string => !!c || c === ''))
  return el
}

/** Outlines on a 16 by 16 grid. */
const ICONS = {
  search: 'M7 12A5 5 0 1 0 7 2a5 5 0 0 0 0 10M10.6 10.6 14 14',
  list: 'M6 4h8M6 8h8M6 12h8M2.5 4h.01M2.5 8h.01M2.5 12h.01',
  back: 'M10 3 5 8l5 5',
  forward: 'm6 3 5 5-5 5',
  chevron: 'm6 4 4 4-4 4',
  plus: 'M8 3v10M3 8h10',
  minus: 'M3 8h10',
  fit: 'M2 6V2h4M10 2h4v4M14 10v4h-4M6 14H2v-4',
  fold: 'M2 8h12M8 1.5V6M5.8 4 8 6l2.2-2M8 14.5V10M5.8 12 8 10l2.2 2',
  unfold: 'M2 8h12M8 6V1.5M5.8 3.5 8 1.5l2.2 2M8 10v4.5M5.8 12.5 8 14.5l2.2-2',
  turn: 'M3 5h8a2 2 0 0 1 2 2v6M10.5 10.5 13 13l2.5-2.5M5.5 2.5 3 5l2.5 2.5',
  close: 'm4 4 8 8M12 4l-8 8',
  map: 'M2 3h12v10H2zM8 8h4v3H8z',
  grip: 'M3 11 11 3M3 6.5 6.5 3',
  dockRight: 'M2 3h12v10H2zM10 3v10',
  dockBottom: 'M2 3h12v10H2zM2 9.5h12',
  copy: 'M5.5 5.5h8v8h-8zM3 10.5H2.5v-8h8V3',
  undo: 'M6 3 2.5 6.5 6 10M3 6.5h6.5a3.5 3.5 0 0 1 0 7H7',
  done: 'm3 8.5 3.5 3.5L13 4.5',
  open: 'M9 2h5v5M14 2 7.5 8.5M12 9.5V14H2V4h4.5',
} as const

export function icon(name: keyof typeof ICONS): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  svg.setAttribute('viewBox', '0 0 16 16')
  svg.setAttribute('class', 'icon')
  svg.setAttribute('aria-hidden', 'true')
  const path = document.createElementNS(ns, 'path')
  path.setAttribute('d', ICONS[name])
  svg.append(path)
  return svg
}

/** Follows the pointer from where it is pressed until it is let go, also outside of the element. */
export function onDrag(e: HTMLElement, start: (down: PointerEvent) => { move: (at: PointerEvent) => void; end?: () => void } | undefined): void {
  e.addEventListener('pointerdown', (down) => {
    const drag = down.button === 0 ? start(down) : undefined
    if (!drag) return
    e.setPointerCapture(down.pointerId)
    e.classList.add('dragging')
    e.addEventListener('pointermove', drag.move)
    // Also comes after pointerup and pointercancel.
    e.addEventListener('lostpointercapture', () => {
      e.removeEventListener('pointermove', drag.move)
      e.classList.remove('dragging')
      drag.end?.()
    }, { once: true })
  })
}

/** A button that shows only an icon; the label is its tooltip and accessible name. */
export function iconButton(name: keyof typeof ICONS, label: string, onclick: () => void): HTMLButtonElement {
  const button = h('button', { className: 'icon-button', title: label, onclick }, icon(name))
  button.setAttribute('aria-label', label)
  return button
}
