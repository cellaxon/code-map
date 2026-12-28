// Which steps of a path are shown when what comes after some of them is folded away.
import type { Flow, FlowNode } from '../core/types'

/** What follows a step, counted. */
export interface Beyond {
  steps: number
  /** Statements and entities. */
  data: number
  /** Statements that write, and methods of repositories that do so without one. */
  writes: number
  /** Requests to other services and messages. */
  external: number
  uncertain: number
}

const isData = ({ kind }: FlowNode): boolean => kind === 'sql' || kind === 'entity'

/** A path with some of its steps folded: their calls are not followed. What can also be reached in another way stays. */
export class Folding {
  private readonly nodes: Map<string, FlowNode>
  /** The steps that each step calls, without itself and without the types that go in and out. */
  private readonly next = new Map<string, string[]>()
  private readonly beyondOf = new Map<string, FlowNode[]>()
  /** The IDs of the steps that are shown, until something is folded or unfolded. */
  private known?: Set<string>
  /** Where the path begins: the endpoint and what nothing else leads to. */
  private readonly roots: string[]

  /** `folded` is changed along, so that it can be kept for the next time. */
  constructor(
    readonly flow: Flow,
    readonly folded = new Set<string>(),
  ) {
    this.nodes = new Map(flow.nodes.map((n) => [n.id, n]))
    const led = new Set<string>()
    for (const e of flow.edges) {
      if (e.io || e.from === e.to || !this.nodes.has(e.to)) continue
      const list = this.next.get(e.from)
      if (list) list.push(e.to)
      else this.next.set(e.from, [e.to])
      led.add(e.to)
    }
    const types = new Set(flow.edges.flatMap((e) => (e.io ? [e.io === 'request' ? e.from : e.to] : [])))
    this.roots = flow.nodes.filter((n) => n.kind === 'endpoint' || (!led.has(n.id) && !types.has(n.id))).map((n) => n.id)
    // The code may have changed since.
    for (const id of folded) if (!this.canFold(id)) folded.delete(id)
  }

  canFold(id: string): boolean {
    return this.next.has(id) && this.nodes.get(id)?.kind !== 'endpoint'
  }

  toggle(id: string): void {
    if (!this.folded.delete(id) && this.canFold(id)) this.folded.add(id)
    this.known = undefined
  }

  /**
   * Shows about this many steps, those closest to the endpoint, and folds the rest. What the endpoint leads to is
   * always open, so with 0 only that is.
   */
  open(limit: number): void {
    this.folded.clear()
    this.known = undefined
    if (this.nodes.size <= limit) return
    const shown = new Set(this.roots)
    const starts = new Set(this.roots.flatMap((id) => this.next.get(id) ?? []))
    // Grows while it is walked, which goes through the steps by their distance.
    for (const id of shown) {
      const calls = this.next.get(id) ?? []
      const fresh = calls.filter((to) => !shown.has(to))
      if (this.canFold(id) && !starts.has(id) && shown.size + fresh.length > limit) continue
      for (const to of fresh) shown.add(to)
    }
    // Also what is not shown: whoever unfolds a step sees the next ones, not all that follows.
    for (const id of this.nodes.keys()) {
      if (this.canFold(id) && !starts.has(id) && !(shown.has(id) && (this.next.get(id) ?? []).every((to) => shown.has(to)))) this.folded.add(id)
    }
  }

  /** Unfolds the shortest way to a step, if it is not shown. Whether anything had to be unfolded. */
  reveal(id: string): boolean {
    if (!this.nodes.has(id) || this.visible().has(id)) return false
    const before = this.folded.size
    const from = new Map<string, string | undefined>(this.roots.map((r) => [r, undefined]))
    for (const at of from.keys()) {
      if (at === id) break
      for (const to of this.next.get(at) ?? []) if (!from.has(to)) from.set(to, at)
    }
    for (let at = from.get(id); at !== undefined; at = from.get(at)) this.folded.delete(at)
    this.known = undefined
    return this.folded.size < before
  }

  private visible(): Set<string> {
    if (this.known) return this.known
    const shown = new Set(this.roots)
    for (const id of shown) if (!this.folded.has(id)) for (const to of this.next.get(id) ?? []) shown.add(to)
    for (const e of this.flow.edges) {
      if (e.io === 'request' && shown.has(e.to)) shown.add(e.from)
      if (e.io === 'response' && shown.has(e.from)) shown.add(e.to)
    }
    return (this.known = shown)
  }

  /** Whether one of these steps comes after a folded one and is not shown elsewhere. */
  hides(id: string, steps: ReadonlySet<string>): boolean {
    return steps.size > 0 && this.folded.has(id) && this.after(id).some((n) => steps.has(n.id) && !this.visible().has(n.id))
  }

  /** The path as it is shown. */
  shown(): Flow {
    if (!this.folded.size) return this.flow
    const shown = this.visible()
    return {
      nodes: this.flow.nodes.filter((n) => shown.has(n.id)),
      edges: this.flow.edges.filter((e) => shown.has(e.from) && shown.has(e.to) && (e.io || !this.folded.has(e.from))),
    }
  }

  /** All that comes after a step, whether it is shown or not, in the order in which the path reaches it. */
  after(id: string): readonly FlowNode[] {
    let list = this.beyondOf.get(id)
    if (!list) {
      const seen = new Set([id])
      for (const at of seen) for (const to of this.next.get(at) ?? []) seen.add(to)
      seen.delete(id)
      list = [...seen].flatMap((x) => this.nodes.get(x) ?? [])
      this.beyondOf.set(id, list)
    }
    return list
  }

  beyond(id: string): Beyond {
    const after = this.after(id)
    const count = (is: (n: FlowNode) => boolean): number => after.filter(is).length
    return { steps: after.length, data: count(isData), writes: count((n) => n.op === 'write' && n.kind !== 'external'), external: count((n) => n.kind === 'external'), uncertain: count((n) => !!n.uncertain) }
  }
}
