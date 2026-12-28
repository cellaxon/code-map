import type { FlowNode } from '../core/types'
import type { Translate } from '../shared/messages'
import { h, icon, iconButton } from './dom'
import { findSteps } from './find-steps'

export interface PathFindOptions {
  t: Translate
  /** All steps of the path, also those that are folded away. */
  nodes: () => readonly FlowNode[]
  /** These are what was found: nothing, once the search is closed. `typed` when the user looks for something else. */
  onFound: (found: readonly FlowNode[], typed: boolean) => void
  onGo: (n: FlowNode) => void
  onClose: () => void
}

/** Finds steps on the path that is shown. */
export class PathFind {
  readonly element: HTMLElement
  private readonly input: HTMLInputElement
  private readonly count = h('span', { className: 'muted small' })
  private readonly steps: HTMLButtonElement[]
  private found: FlowNode[] = []
  /** Which of them was gone to last. */
  private at = -1

  constructor(private readonly o: PathFindOptions) {
    const { t } = o
    this.input = h('input', { type: 'text', placeholder: t('find.placeholder'), oninput: () => this.search(true) })
    this.input.setAttribute('aria-label', t('find.placeholder'))
    this.count.setAttribute('role', 'status')
    this.steps = [iconButton('back', t('find.previous'), () => this.go(-1)), iconButton('forward', t('find.next'), () => this.go(1))]
    this.element = h('div', { id: 'path-find', hidden: true }, icon('search'), this.input, this.count, ...this.steps, iconButton('close', t('find.close'), () => this.close()))
    this.element.setAttribute('role', 'search')
    this.element.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') this.close()
      else if (e.key === 'Enter' && e.target === this.input && !e.isComposing) this.go(e.shiftKey ? -1 : 1)
      else return
      e.preventDefault()
    })
  }

  get isOpen(): boolean {
    return !this.element.hidden
  }

  open(): void {
    this.element.hidden = false
    this.input.focus()
    this.input.select()
    this.search(true)
  }

  private close(): void {
    this.element.hidden = true
    this.found = []
    this.o.onFound([], false)
    this.o.onClose()
  }

  /** Looks again: for something else, or on another path. */
  search(typed = false): void {
    if (!this.isOpen) return
    const last = typed ? undefined : this.found[this.at]?.id
    this.found = findSteps(this.o.nodes(), this.input.value)
    this.at = last === undefined ? -1 : this.found.findIndex((n) => n.id === last)
    this.tell()
    this.o.onFound(this.found, typed)
  }

  private go(by: 1 | -1): void {
    const { length } = this.found
    if (!length) return
    this.at = this.at < 0 ? (by > 0 ? 0 : length - 1) : (this.at + by + length) % length
    this.tell()
    const step = this.found[this.at]
    if (step) this.o.onGo(step)
  }

  private tell(): void {
    const { length } = this.found
    this.count.textContent = this.input.value.trim() ? (this.at < 0 ? String(length) : `${this.at + 1}/${length}`) : ''
    this.count.classList.toggle('doubt', !length)
    for (const b of this.steps) b.disabled = !length
  }
}
