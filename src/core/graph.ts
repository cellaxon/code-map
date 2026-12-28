import type { AppliedLink } from './call-graph'
import type { Codebase, Connected, Entrance, EntryPoint, FunctionInfo } from './code'
import { CodeMapError } from './errors'
import { questionOf, WHO_CALLS, type CodeRecord } from './records'
import { isDynamic } from './sql-tables'
import type { EndpointInfo, FileProblem, Flow, FlowEdge, FlowNode, Gaps, Marks, RecordStatus, TableInfo, TypeRef, UncertainItem } from './types'
import { Vertices, type Arc, type EdgeData, type Vertex } from './vertices'

/** Paths are short; this only guards against a chain that would make a drawing useless. */
export const DEFAULT_MAX_DEPTH = 40

/** A record after it was matched against the current code. */
export type AppliedRecord = CodeRecord & { status: RecordStatus; /** Labels of the gaps that a note about a class settles. */ gaps?: string[] }

export interface GraphInput {
  code: Codebase
  /** Without those that a record stands for. */
  entryPoints: readonly EntryPoint[]
  records: AppliedRecord[]
  files: FileProblem[]
  maxDepth?: number
}

interface Entry {
  info: Omit<EndpointInfo, 'nodes' | 'writes' | 'uncertain' | 'data'>
  /** Where the path starts: the handler, then what else runs as part of this endpoint. */
  starts: { vertex: Vertex; edge: EdgeData }[]
  provenance?: Provenance
  requests: Vertex[]
  responses: Vertex[]
  /** One bit per vertex. */
  members: Uint32Array
}
type Provenance = Pick<FlowEdge, 'source' | 'annId' | 'stale' | 'confirmed'>

const provenance = (r: AppliedRecord): Provenance => ({ source: 'agent', annId: r.id, ...(r.status === 'stale' ? { stale: true } : {}), ...(r.confirmed ? { confirmed: true } : {}) })
const has = (bits: Uint32Array, i: number): boolean => ((bits[i >> 5] ?? 0) & (1 << (i & 31))) !== 0
const add = (bits: Uint32Array, i: number): void => {
  bits[i >> 5] = (bits[i >> 5] ?? 0) | (1 << (i & 31))
}

/** The map of a project: which endpoint reaches what. Full paths are put together when asked for. */
export class Graph {
  readonly endpoints: EndpointInfo[]
  readonly gaps: Gaps
  private readonly vertices = new Vertices()
  private readonly parts: Connected[]
  private readonly entries = new Map<string, Entry>()
  private readonly maxDepth: number
  /** Vertices that are part of some path. */
  private readonly reached: Uint32Array
  private readonly cut = new Set<Vertex>()
  private typeUsers?: Map<string, { type: TypeRef; users: Vertex[] }>
  private callers?: { from: Vertex; uncertain: boolean }[][]

  constructor(private readonly input: GraphInput) {
    this.maxDepth = input.maxDepth ?? DEFAULT_MAX_DEPTH
    const links = new Map<string, AppliedLink[]>()
    for (const r of input.records) {
      if (r.type !== 'link' || r.status === 'broken') continue
      const link = { ...r, edge: { line: r.line, ...provenance(r) } }
      const list = links.get(r.from)
      if (list) list.push(link)
      else links.set(r.from, [link])
    }
    this.parts = input.code.parts.map((p) => p.connect(this.vertices, links, input.entryPoints))
    this.vertices.finish()
    this.addEntries()
    const words = (this.vertices.all.length >> 5) + 1
    this.reached = new Uint32Array(words)
    this.endpoints = [...this.entries.values()].map((e) => {
      e.members = new Uint32Array(words)
      return this.summarise(e)
    })
    this.gaps = this.findGaps()
  }

  private addEntries(): void {
    const { code, entryPoints, records } = this.input
    const enter = (method: FunctionInfo, e?: EntryPoint): Entrance => {
      for (const p of this.parts) {
        const found = p.enter(method.id, e)
        if (found) return found
      }
      throw new Error(`no code for ${method.id}`)
    }
    const add = (info: Entry['info'], { vertex, requests, responses, before = [] }: Entrance, p?: Provenance): void => {
      this.entries.set(info.id, { info, starts: [{ vertex, edge: {} }, ...before.map((b) => ({ vertex: b.vertex, edge: { via: b.via } }))], ...(p ? { provenance: p } : {}), requests, responses, members: new Uint32Array(0) })
    }
    for (const e of entryPoints) {
      const { method, controller } = e
      const entrance = enter(method, e)
      // Most of what runs at the start only prepares the class it is in, and most filters and interceptors only look at the request.
      if ((e.entryType === 'startup' || e.entryType === 'filter' || e.entryType === 'interceptor') && !entrance.vertex.leadsToData) continue
      add({ id: e.id, http: e.http, path: e.path, pathLiteral: e.pathLiteral, handler: `${controller.name}.${method.name}`, file: method.file, line: method.line }, entrance)
    }
    for (const r of records) {
      const method = r.type === 'entry' && r.status !== 'broken' ? code.function(r.method) : undefined
      if (r.type !== 'entry' || !method) continue
      const p = provenance(r)
      const http = r.entryType.toUpperCase()
      const entrance = enter(method)
      for (const e of entryPoints) {
        // "*" stands for every request, which schedulers, listeners, other filters and the start are not.
        if (!r.appliesTo.some((id) => id === e.id || (id === '*' && !e.entryType))) continue
        this.entries.get(e.id)?.starts.push({ vertex: entrance.vertex, edge: { via: `${http}: ${r.name}`, ...p } })
      }
      add({ id: `ep:${r.id}`, http, path: r.name, pathLiteral: true, handler: `${method.owner.name}.${method.name}`, file: method.file, line: method.line, ...p }, entrance, p)
    }
  }

  // --- paths ---------------------------------------------------------------------------------------------

  /** Visits the path breadth first, so that every vertex is seen at its shortest depth. */
  private walk(e: Entry, visit: (v: Vertex, depth: number, isCut: boolean) => void): void {
    const { all } = this.vertices
    const seen = new Uint32Array((all.length >> 5) + 1)
    let level: Vertex[] = []
    for (const { vertex } of e.starts) {
      if (has(seen, vertex.index)) continue
      add(seen, vertex.index)
      level.push(vertex)
    }
    for (let depth = 1; level.length; depth++) {
      const next: Vertex[] = []
      for (const v of level) {
        const isCut = depth >= this.maxDepth && !!v.leadsToData
        visit(v, depth, isCut)
        if (isCut) continue
        for (const { to } of v.out) {
          const target = all[to]
          if (!target || has(seen, to) || !this.vertices.isUseful(to)) continue
          add(seen, to)
          next.push(target)
        }
      }
      level = next
    }
  }

  private summarise(e: Entry): EndpointInfo {
    const info = { ...e.info, nodes: 1, writes: false, uncertain: !e.info.pathLiteral, data: false }
    const versions = new Set<string>()
    const count = (v: Vertex): void => {
      if (has(e.members, v.index)) return
      add(e.members, v.index)
      add(this.reached, v.index)
      const { id, op, uncertain, kind } = v.node
      const others = this.vertices.get(id).length > 1
      if (!versions.has(id)) info.nodes++
      if (others) versions.add(id)
      if (op === 'write') info.writes = true
      if (uncertain) info.uncertain = true
      if (kind === 'sql' || kind === 'entity') info.data = true
    }
    this.walk(e, (v, _, isCut) => {
      count(v)
      if (isCut) {
        this.cut.add(v)
        info.uncertain = true
      } else if (!info.uncertain) info.uncertain = v.out.some((a) => a.edge.uncertain && this.vertices.isUseful(a.to))
    })
    for (const v of [...e.requests, ...e.responses]) count(v)
    return info
  }

  flow(id: string): Flow {
    const e = this.entries.get(id)
    if (!e) throw new CodeMapError('unknownEndpoint', { id })
    const { info } = e
    const nodes = new Map<string, FlowNode>()
    const edges = new Map<string, FlowEdge>()
    const connect = (from: string, to: string, edge: EdgeData): void => {
      const key = `${from}>${to}`
      const known = edges.get(key)
      // For one class it may be known what is called, and for another one not.
      if (!known || (known.uncertain && !edge.uncertain)) edges.set(key, { from, to, ...edge })
    }
    nodes.set(id, {
      id,
      kind: 'endpoint',
      label: `${info.http} ${info.path}`,
      file: info.file,
      line: info.line,
      depth: 0,
      ...(info.pathLiteral ? {} : { uncertain: true, note: 'pathConstant' as const }),
      ...e.provenance,
    })
    for (const s of e.starts) connect(id, s.vertex.node.id, s.edge)
    this.walk(e, (v, depth, isCut) => {
      const types = this.vertices.types(v)
      const tables = this.vertices.tablesOf(v)
      if (!nodes.has(v.node.id) || isCut) nodes.set(v.node.id, { ...v.node, depth: nodes.get(v.node.id)?.depth ?? depth, ...(isCut ? { uncertain: true, note: 'depthLimit' as const } : {}), ...(types.length ? { types } : {}), ...(tables ? { tables } : {}) })
      if (isCut) return
      for (const a of v.out) {
        const to = this.vertices.all[a.to]
        if (to && this.vertices.isUseful(a.to)) connect(v.node.id, to.node.id, a.edge)
      }
    })
    const handler = e.starts[0]?.vertex.node.id ?? id
    const spec = (v: Vertex, io: 'request' | 'response'): void => {
      const known = nodes.get(v.node.id)
      if (known) known.io ??= io
      else nodes.set(v.node.id, { ...v.node, depth: 1, io })
      if (io === 'request') connect(v.node.id, handler, { io })
      else connect(handler, v.node.id, { io })
    }
    for (const v of e.requests) spec(v, 'request')
    for (const v of e.responses) spec(v, 'response')
    return { nodes: [...nodes.values()], edges: [...edges.values()] }
  }

  // --- the other way round -----------------------------------------------------------------------------------

  /** Endpoints whose path contains a node, or passes a type along. */
  reach(node: string): EndpointInfo[] {
    const using = this.vertices.tableUsers.get(node)?.users.map((u) => u.vertex) ?? []
    const own = this.vertices.get(node)
    // Helpers are left out of the paths, but what calls them is known.
    if (own.length && !own.some((v) => this.vertices.isUseful(v.index))) {
      const { reached } = this.impact([{ nodes: [node], near: [] }])
      return this.endpoints.filter((e) => reached.has(e.id))
    }
    const vertices = [...using, ...own, ...(this.typesInUse().get(node)?.users ?? [])]
    return this.endpoints.filter((info) => {
      const members = this.entries.get(info.id)?.members
      return members && vertices.some((v) => has(members, v.index))
    })
  }

  /** Whether anything on the map, or a helper left out of it, has this ID. */
  has(node: string): boolean {
    return this.vertices.get(node).length > 0 || this.typesInUse().has(node)
  }

  /**
   * The endpoints from which a node of a group, or a method that it affects (`near`), can be reached, also through
   * helpers that are left out of the paths. A type leads only to those that are sure to handle it.
   */
  impact(groups: { nodes: string[]; near: string[] }[]): { reached: Map<string, { by: number[]; uncertain: boolean; node?: string }>; marks: Marks } {
    const reached = new Map<string, { by: number[]; uncertain: boolean; node?: string }>()
    const changed = new Set<Vertex>()
    const near = new Set<Vertex>()
    groups.forEach((group, i) => {
      const find = (ids: string[]): Vertex[] => ids.flatMap((id) => this.vertices.get(id))
      const [own, affected] = [find(group.nodes), find(group.near)]
      const sources = [...own, ...affected, ...group.nodes.flatMap((id) => this.typesInUse().get(id)?.users ?? [])]
      if (!sources.length) return
      const shown = own.filter((v) => this.vertices.isUseful(v.index))
      const calling = this.above([...own.filter((v) => !this.vertices.isUseful(v.index)), ...affected], true, (v) => this.vertices.isUseful(v.index))
      for (const v of shown) changed.add(v)
      for (const v of calling) if (this.vertices.isUseful(v.index)) near.add(v)
      const [certain, all] = [this.above(sources, false), this.above(own, true)]
      for (const e of this.entries.values()) {
        const starts = [...e.starts.map((s) => s.vertex), ...e.requests, ...e.responses]
        const uncertain = !starts.some((v) => certain.has(v))
        if (uncertain && !starts.some((v) => all.has(v))) continue
        const known = reached.get(e.info.id)
        const node = known?.node ?? [...shown, ...calling, ...sources].find((v) => has(e.members, v.index))?.node.id
        reached.set(e.info.id, { by: [...(known?.by ?? []), i], uncertain: uncertain && (known?.uncertain ?? true), ...(node ? { node } : {}) })
      }
    })
    const ids = (list: Iterable<Vertex>): Set<string> => new Set([...list].map((v) => v.node.id))
    const own = ids(changed)
    return { reached, marks: { changed: [...own], near: [...ids(near)].filter((id) => !own.has(id)) } }
  }

  /** Some vertices and all from which they can be reached, but not beyond one at which to stop. */
  private above(start: Vertex[], alsoUncertain: boolean, stop?: (v: Vertex) => boolean): Set<Vertex> {
    if (!this.callers) {
      const callers: { from: Vertex; uncertain: boolean }[][] = this.vertices.all.map(() => [])
      for (const from of this.vertices.all) for (const { to, edge } of from.out) callers[to]?.push({ from, uncertain: !!edge.uncertain })
      this.callers = callers
    }
    const seen = new Set(start)
    for (const v of seen) {
      if (stop?.(v)) continue
      for (const { from, uncertain } of this.callers[v.index] ?? []) if (alsoUncertain || !uncertain) seen.add(from)
    }
    return seen
  }

  /** Who uses a table. An API that passes an entity along, without reading or saving it, does not. */
  table(id: string): TableInfo | null {
    const table = this.vertices.tableUsers.get(id)
    if (!table) return null
    const writeFirst = <T extends { op: string }>(list: T[]): T[] => list.toSorted((a, b) => Number(b.op === 'write') - Number(a.op === 'write'))
    const reach = this.endpoints.flatMap(({ id: endpoint, http, path }) => {
      const members = this.entries.get(endpoint)?.members
      const own = members ? table.users.filter((u) => has(members, u.vertex.index)) : []
      const first = own.find((u) => u.op === 'write' && !u.along) ?? own.find((u) => u.op === 'write') ?? own[0]
      return first ? [{ id: endpoint, http, path, op: first.op, ...(first.along ? { along: true } : {}), node: first.vertex.node.id }] : []
    })
    const uses = table.users.map(({ vertex: { node: n }, op, along }) => ({ id: n.id, kind: n.kind, label: n.label, file: n.file, line: n.line, ...(n.sub ? { sub: n.sub } : {}), op, ...(along ? { along } : {}) }))
    return { id, name: table.name, ...(isDynamic(table.name) ? { uncertain: true } : {}), uses: writeFirst(uses), reach: writeFirst(reach) }
  }

  /** Every node and type that is part of some path, and every table. */
  items(): (TypeRef & Partial<FlowNode>)[] {
    const nodes = new Map<string, TypeRef & Partial<FlowNode>>(this.reachedVertices().map((v) => [v.node.id, v.node]))
    for (const { id, name, at } of this.vertices.tableUsers.values()) nodes.set(id, { id, kind: 'table', label: name, ...at, ...(isDynamic(name) ? { uncertain: true } : {}) })
    for (const [id, { type }] of this.typesInUse()) if (!nodes.has(id)) nodes.set(id, type)
    return [...nodes.values()]
  }

  /** The methods where paths start. */
  handlers(): FunctionInfo[] {
    return [...this.entries.values()].flatMap((e) => e.starts[0]?.vertex.method ?? [])
  }

  handledBy(method: FunctionInfo): EndpointInfo[] {
    return this.endpoints.filter((e) => this.entries.get(e.id)?.starts[0]?.vertex.node.id === `m:${method.id}`)
  }

  private reachedVertices(): Vertex[] {
    return this.vertices.all.filter((v) => has(this.reached, v.index))
  }

  private typesInUse(): Map<string, { type: TypeRef; users: Vertex[] }> {
    if (this.typeUsers) return this.typeUsers
    const out = (this.typeUsers = new Map<string, { type: TypeRef; users: Vertex[] }>())
    for (const v of this.reachedVertices()) {
      for (const type of this.vertices.types(v)) {
        const known = out.get(type.id)
        if (known) known.users.push(v)
        else out.set(type.id, { type, users: [v] })
      }
    }
    return out
  }

  // --- what the map does not know -----------------------------------------------------------------------------

  private findGaps(): Gaps {
    const ids = (status: RecordStatus): string[] => this.input.records.filter((r) => r.type !== 'checked' && r.status === status).map((r) => r.id)
    return {
      entryCandidates: this.parts.flatMap((p) => p.entryCandidates((id) => this.vertices.get(id).some((v) => has(this.reached, v.index)))).filter((c) => !this.isChecked([c], WHO_CALLS)),
      uncertain: this.uncertain()
        .filter((u) => !this.isChecked([u, ...(u.also ?? [])], questionOf(u), u.label)),
      broken: ids('broken'),
      stale: ids('stale'),
      files: this.input.files,
      unusedStatements: this.parts.flatMap((p) => p.unusedStatements()),
    }
  }

  /** Whether someone has looked at a question that comes up at some places, and found nothing to add. */
  private isChecked(places: { file: string; line: number }[], question: string, label?: string): boolean {
    const answers = this.input.records.filter((r) => r.type === 'checked' && r.status !== 'broken' && r.about.includes(question) && places.some((p) => p.file === r.file && p.line === r.line))
    for (const r of answers) {
      r.status = 'ok'
      if (label && r.type === 'checked' && this.input.code.owner(r.method)) (r.gaps ??= []).push(label)
    }
    return answers.length > 0
  }

  private uncertain(): UncertainItem[] {
    const out: UncertainItem[] = []
    // The versions of a method are one node, and what is not known about them is one question.
    const reached = Map.groupBy(this.reachedVertices(), (v) => v.node.id)
    for (const list of reached.values()) {
      const n = list.find((v) => v.node.uncertain)?.node
      if (n) out.push({ label: n.label, note: n.note ?? 'unknownReceiver', file: n.file, line: n.line, ...(n.sub ? { detail: n.sub } : {}) })
    }
    const alike = new Map<string, UncertainItem>()
    for (const n of new Map([...this.cut].map((v) => [v.node.id, v.node])).values()) out.push({ label: n.label, note: 'depthLimit', file: n.file, line: n.line })
    for (const versions of reached.values()) {
      const [v] = versions
      if (!v) continue
      const arcs = versions.flatMap((x) => x.out)
      // One item per call site, listing what it could mean.
      const sites = new Map<string, { note: FlowEdge['note']; line: number; targets: Set<string>; choice: string | undefined }>()
      const callOf = (a: Arc): string => `${a.edge.line}:${a.edge.note === 'eventSubtype' ? '' : this.vertices.all[a.to]?.node.label.split('.').pop()}`
      // One listener that someone added stands for all that hear the same event.
      const settled = new Set(arcs.filter((a) => a.edge.source && !a.edge.stale).flatMap((a) => [callOf(a), `${a.edge.line}:`]))
      for (const arc of arcs) {
        const { to, edge } = arc
        const target = this.vertices.all[to]?.node
        if (!edge.uncertain || !edge.note || !target || target.uncertain || !has(this.reached, to) || settled.has(callOf(arc))) continue
        const key = `${edge.note}:${callOf(arc)}`
        const site = sites.get(key)
        const line = edge.line ?? v.node.line
        if (site) site.targets.add(target.label)
        else sites.set(key, { note: edge.note, line, targets: new Set([target.label]), choice: edge.note === 'multipleImpl' ? arc.choice : undefined })
      }
      for (const { note, line, targets, choice } of sites.values()) {
        if (!note) continue
        // Many calls on one interface are one question.
        const key = choice ?? [...targets].sort().join()
        const first = note === 'multipleImpl' ? alike.get(key) : undefined
        if (first) {
          ;(first.also ??= []).push({ file: v.node.file, line })
          if (choice) first.sameBean = true
          continue
        }
        const item = { label: `${v.node.label} → ${[...targets].join(', ')}`, note, file: v.node.file, line }
        if (note === 'multipleImpl') alike.set(key, item)
        out.push(item)
      }
    }
    return out
  }
}
