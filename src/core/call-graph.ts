import type { Connected, Entrance, EntryPoint, FunctionInfo, OwnerInfo } from './code'
import type { LinkRecord } from './records'
import type { EntryCandidate, Note, UnusedStatement } from './types'
import type { EdgeData, Vertex, Vertices } from './vertices'

export type AppliedLink = LinkRecord & { edge: EdgeData }

/** What a call site leads to. */
export interface Call<M extends FunctionInfo> {
  name: string
  line: number
  targets: M[]
  /** Set when the target is a guess among several. */
  doubt?: Note
  /** The object comes out of a collection, so every implementation can be meant: which one is decided while the program runs. */
  any?: true
  /** With several implementations, of which one is put in place from outside: whoever knows which one knows it for every call with the same key. */
  choice?: { key: string; methods: Map<OwnerInfo, M[]> }
  /** An event is published, and the targets are its listeners. */
  event?: {
    /** Listeners that hear only some of the events this may be. */
    possible: Set<M>
    /** Every listener of the project, when the type of the event could not be inferred. */
    unknown?: M[]
  }
}

/**
 * Puts the calls of one language on the map. What a record settles, which calls lead to data and which methods
 * nobody calls follows from the calls alone and is the same for every language; what a call means is not.
 */
export abstract class CallGraph<M extends FunctionInfo, C extends Call<M>> implements Connected {
  /** Every function with a body, and the versions of those that need them. */
  protected abstract readonly calls: Map<M, C[]>
  private reachesData = new Set<M>()
  /** Asked for again and again when many functions are looked at with all that is below them. */
  private readonly below = new Map<M, { callees: M[]; data: string[] }>()
  /** The classes that records leave for a choice: none when they do not agree. */
  private readonly answers = new Map<string, { owners: OwnerInfo[]; edge: EdgeData }>()

  constructor(
    protected readonly map: Vertices,
    private readonly links: Map<string, AppliedLink[]>,
  ) {}

  /** To be called once the calls are known. */
  protected build(): void {
    this.reachesData = this.computeReachesData()
    this.collectAnswers()
    for (const m of this.calls.keys()) this.expand(m)
  }

  // --- what each language knows ----------------------------------------------------------------------------

  protected abstract function(id: string): M | undefined
  protected abstract vertex(m: M): Vertex
  /** The function belongs to data access: without a body it stands for a statement. */
  protected abstract isDataAccess(m: M): boolean
  /** Names of the data that a call reads or writes itself; none for any other call. */
  protected abstract dataName(call: C): string | undefined
  /** Adds what a call leads to besides functions of the project. `next` counts the things in a function that have no name of their own. */
  protected abstract attach(from: Vertex, m: M, call: C, edge: EdgeData, next: () => number): void
  /** The same for a function without a body that a record names. */
  protected abstract attachTarget(from: Vertex, m: M, to: M, edge: EdgeData): void
  /** Functions that a call could mean of which it is not known on what it is made. */
  protected abstract possibleTargets(call: C, m: M, index: number): M[]
  /** Nobody asks who calls it: it is there for others to call, or never runs. */
  protected abstract needsNoCaller(m: M): boolean
  protected abstract describe(m: M): Pick<EntryCandidate, 'annotations' | 'supers'>
  abstract enter(id: string, entry?: EntryPoint): Entrance | undefined
  abstract unusedStatements(): UnusedStatement[]
  /** Only a declaration was found. */
  protected hasNoImplementation(_call: C): boolean {
    return false
  }
  /** False for what looks like a call and runs nothing. */
  protected runs(_target: M): boolean {
    return true
  }

  // --- facts about functions ---------------------------------------------------------------------------------

  protected leadsToData(m: M): boolean {
    return this.reachesData.has(m)
  }

  /** Without the versions of functions. */
  protected functionsWithBody(): M[] {
    return [...this.calls.keys()].filter((m) => !m.self)
  }

  /** The functions that a function calls, each once, and the names of the data that it works on itself. */
  private next(m: M): { callees: M[]; data: string[] } {
    let next = this.below.get(m)
    if (!next) {
      const calls = this.calls.get(m) ?? []
      const callees = new Set(calls.flatMap((c) => c.targets))
      for (const { to } of this.linked(m)) if (!this.isStatement(to)) callees.add(to)
      next = { callees: [...callees], data: [...calls.flatMap((c) => this.dataName(c) ?? []), ...this.linkedStatements(m).map((to) => `${to.owner.name}.${to.name}`)] }
      this.below.set(m, next)
    }
    return next
  }

  private linked(m: M): { to: M; edge: EdgeData }[] {
    return (this.links.get(m.id) ?? []).flatMap((l) => {
      const to = this.function(l.to)
      return to ? [{ to, edge: l.edge }] : []
    })
  }

  private isStatement(m: M): boolean {
    return !m.hasBody && this.isDataAccess(m)
  }

  /** Data access that records add to a function. */
  protected linkedStatements(m: M): M[] {
    return this.linked(m).flatMap(({ to }) => (this.isStatement(to) ? [to] : []))
  }

  private computeReachesData(): Set<M> {
    const callers = new Map<M, M[]>()
    const queue: M[] = []
    for (const m of this.calls.keys()) {
      const { callees, data } = this.next(m)
      if (data.length) queue.push(m)
      for (const c of callees) {
        const list = callers.get(c)
        if (list) list.push(m)
        else callers.set(c, [m])
      }
    }
    const seen = new Set(queue)
    for (const m of seen) for (const c of callers.get(m) ?? []) seen.add(c)
    return seen
  }

  /** Functions that lead to data access but that no known entry point reaches and nothing calls. */
  entryCandidates(isReached: (node: string) => boolean): EntryCandidate[] {
    const called = new Set<string>()
    for (const m of this.calls.keys()) for (const c of this.next(m).callees) if (c.id !== m.id) called.add(c.id)
    return this.functionsWithBody()
      .filter((m) => !called.has(m.id) && this.leadsToData(m) && !isReached(`m:${m.id}`) && !this.needsNoCaller(m))
      .map((m) => {
        const data = [...this.dataBelow(m)]
        return { id: m.id, class: m.owner.fqn, method: m.name, file: m.file, line: m.line, ...this.describe(m), reaches: data.slice(0, 8), reachCount: data.length }
      })
  }

  private dataBelow(start: M): Set<string> {
    const seen = new Set([start])
    const data = new Set<string>()
    for (const m of seen) {
      if (!this.leadsToData(m)) continue
      const next = this.next(m)
      for (const name of next.data) data.add(name)
      for (const c of next.callees) seen.add(c)
    }
    return data
  }

  // --- what records say ----------------------------------------------------------------------------------------

  /** Someone has recorded what this call means. */
  private isSettled(m: M, call: C): boolean {
    return (this.links.get(m.id) ?? []).some((l) => !l.edge.stale && l.edge.line === call.line && (call.event || this.function(l.to)?.name === call.name))
  }

  /** A record about one call on an object that is put in place also tells what the others call. */
  private collectAnswers(): void {
    for (const [from, links] of this.links) {
      const m = this.function(from)
      for (const call of (m && this.calls.get(m)) ?? []) {
        if (!call.choice) continue
        const { key, methods } = call.choice
        for (const l of links) {
          if (l.edge.stale || l.edge.line !== call.line) continue
          // Several classes may inherit the method.
          const owners = [...methods].filter(([, own]) => own.some((x) => x.id === l.to)).map(([o]) => o)
          if (!owners.length) continue
          const known = this.answers.get(key)
          this.answers.set(key, { owners: known ? known.owners.filter((o) => owners.includes(o)) : owners, edge: known?.edge ?? l.edge })
        }
      }
    }
  }

  /** What a call leads to according to a record about another call on the same object. */
  private answerTo({ choice }: C): { methods: M[]; edge: EdgeData } | undefined {
    const answer = choice && this.answers.get(choice.key)
    if (!answer) return undefined
    const methods = [...new Set(answer.owners.flatMap((o) => choice.methods.get(o) ?? []))]
    return new Set(methods.map((x) => x.owner)).size === 1 ? { methods, edge: answer.edge } : undefined
  }

  // --- building --------------------------------------------------------------------------------------------------

  private expand(m: M): void {
    const { map } = this
    const from = this.vertex(m)
    let unnamed = 0
    this.calls.get(m)?.forEach((call, i) => {
      const doubt = call.doubt ? { uncertain: true, note: call.doubt } : call.any ? { note: 'anyImpl' as const } : {}
      for (const t of call.targets) {
        if (t.id === m.id || !this.runs(t)) continue
        const to = this.vertex(t)
        const remark = call.event ? (call.event.possible.has(t) ? { uncertain: true, note: 'eventSubtype' as const } : { note: 'event' as const }) : doubt
        map.connect(from, to, { line: call.line, ...remark }, call.choice?.key)
        if (this.hasNoImplementation(call)) map.flag(to, 'noImpl')
      }
      const settled = this.isSettled(m, call)
      const answer = settled ? undefined : this.answerTo(call)
      for (const t of answer?.methods ?? []) map.connect(from, this.vertex(t), { ...answer?.edge, line: call.line })
      this.attach(from, m, call, { line: call.line, ...doubt }, () => unnamed++)
      const suspects = settled ? [] : this.suspects(call, m, i)
      if (!suspects.length) return
      const note = call.event ? 'unknownEvent' : 'unknownReceiver'
      const to = map.use({
        id: `unknown:${m.id}:${i}`,
        kind: 'unknown',
        label: `?.${call.name}`,
        sub: suspects.slice(0, 3).join(', ') + (suspects.length > 3 ? ', …' : ''),
        note,
        file: m.file,
        line: call.line,
        uncertain: true,
      })
      map.connect(from, to, { uncertain: true, note, line: call.line })
    })
    for (const { to, edge } of this.linked(m)) {
      if (this.isStatement(to)) this.attachTarget(from, m, to, edge)
      else map.connect(from, this.vertex(to), edge)
    }
  }

  /**
   * Functions of the project that a call on something unknown, or an unknown event, could mean, limited to those that lead to
   * data. Calls that cannot matter to the map (library chains, getters) therefore stay out of the list of gaps.
   */
  private suspects(call: C, m: M, index: number): string[] {
    const hits = call.event ? (call.event.unknown ?? []).filter((x) => this.leadsToData(x)) : this.possibleTargets(call, m, index).filter((x) => this.isDataAccess(x) || this.leadsToData(x))
    return [...new Set(hits.map((x) => `${x.owner.name}.${x.name}`))]
  }
}
