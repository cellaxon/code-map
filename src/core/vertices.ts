// Everything any path can contain, built once for the project. The path of an endpoint is then the part of it
// that can be reached from the handler, so shared code is not worked out again for each endpoint.
import type { FunctionInfo } from './code'
import { isDynamic, tableKeys, type SqlTable } from './sql-tables'
import type { FlowEdge, FlowNode, Note, SqlText, TableRef, TypeRef } from './types'

export type NodeData = Omit<FlowNode, 'depth'>
export type EdgeData = Omit<FlowEdge, 'from' | 'to'>
export interface Arc {
  to: number
  edge: EdgeData
  /** Arcs with the same key are calls on the same object, whichever it is. */
  choice?: string
}
interface VertexData {
  method?: FunctionInfo
  /** Calls lead from here to data access. What a message or a request to another service leads to is not a reason to ask who calls the method, and does not count. */
  leadsToData?: boolean
  /** Shown only if it leads to something that is not plain: getters, helpers and form objects are not. */
  isPlain?: boolean
  /** Tables read or written here. */
  uses?: SqlTable[]
  /** The types that are passed through it. Asked for only when the path is shown. */
  typesOf?: () => TypeRef[]
  /** The SQL that is run here, with the parts that it includes. Asked for only when someone looks at it. */
  sqlOf?: (read: (file: string) => string) => SqlText[]
}
export interface Vertex extends VertexData {
  index: number
  /** The versions of a method have the same ID: to the outside they are one node. */
  node: NodeData
  out: Arc[]
  /** Where a path goes on from here, once everything is connected. */
  next: Vertex[]
  /** One of these ways is a guess. */
  isGuess?: boolean
  types?: TypeRef[]
}
interface Place {
  file: string
  line: number
}
export interface TableUsers {
  id: string
  name: string
  /** What declares the table, or else the first statement that uses it. */
  at: Place
  users: { vertex: Vertex; op: 'read' | 'write'; along?: true | undefined }[]
}

export class Vertices {
  readonly all: Vertex[] = []
  private readonly byId = new Map<string, Vertex>()
  private readonly versionsOf = new Map<string, Vertex[]>()
  private useful: Uint8Array = new Uint8Array(0)
  /** Every table that is read or written, by node ID. */
  readonly tableUsers = new Map<string, TableUsers>()
  private readonly declared: { name: string; at: Place }[] = []
  private tableKey: (name: string) => string = (name) => name

  // --- building ------------------------------------------------------------------------------------------

  /** The vertex with the ID of the node, which is made if there is none. */
  use(node: NodeData, data?: VertexData): Vertex {
    let v = this.byId.get(node.id)
    if (!v) {
      v = { index: this.all.length, node, out: [], next: [], ...data }
      this.all.push(v)
      this.byId.set(node.id, v)
    }
    return v
  }

  /** One more vertex for the same node. */
  addVersion(node: NodeData, data: VertexData): Vertex {
    const v: Vertex = { index: this.all.length, node, out: [], next: [], ...data }
    this.all.push(v)
    this.versionsOf.set(node.id, [...(this.versionsOf.get(node.id) ?? []), v])
    return v
  }

  connect(from: Vertex, to: Vertex, edge: EdgeData, choice?: string): void {
    const known = from.out.find((a) => a.to === to.index)
    if (!known) from.out.push({ to: to.index, edge, ...(choice === undefined ? {} : { choice }) })
    // Several calls between the same two methods: a certain one settles it. So does a record, which then stands
    // for the call it settles; one that needs another look settles nothing.
    else if (known.edge.uncertain && !edge.uncertain) known.edge = { ...(edge.stale ? known.edge : {}), ...edge, ...(edge.source ? { line: known.edge.line } : {}) }
  }

  flag(v: Vertex, note: Note): void {
    if (!v.node.uncertain) v.node = { ...v.node, uncertain: true, note }
  }

  /** Where a table is declared, if it is used at all. */
  declareTable(name: string, at: Place): void {
    this.declared.push({ name, at })
  }

  /** To be called once everything is connected. */
  finish(): void {
    this.useful = this.computeUseful()
    for (const v of this.all) {
      const arcs = v.out.filter((a) => this.useful[a.to])
      v.next = arcs.flatMap((a) => this.all[a.to] ?? [])
      v.isGuess = arcs.some((a) => a.edge.uncertain)
    }
    this.tableKey = tableKeys(this.all.flatMap((v) => (v.uses ?? []).map((u) => u.name)))
    for (const vertex of this.all) {
      for (const { name, op, along, at } of vertex.uses ?? []) {
        const id = this.tableId(name, vertex)
        const known = this.tableUsers.get(id)
        if (known) known.users.push({ vertex, op, along })
        else this.tableUsers.set(id, { id, name, at: at ?? { file: vertex.node.file, line: vertex.node.line }, users: [{ vertex, op, along }] })
      }
    }
    for (const { name, at } of this.declared) {
      const known = this.tableUsers.get(this.tableId(name))
      if (known) known.at = at
    }
  }

  private computeUseful(): Uint8Array {
    const incoming: number[][] = this.all.map(() => [])
    for (const v of this.all) for (const a of v.out) incoming[a.to]?.push(v.index)
    const useful = new Uint8Array(this.all.length)
    const queue = this.all.filter((v) => !v.isPlain || v.node.uncertain).map((v) => v.index)
    for (const i of queue) useful[i] = 1
    for (let i = queue.pop(); i !== undefined; i = queue.pop()) {
      for (const from of incoming[i] ?? []) {
        if (useful[from]) continue
        useful[from] = 1
        queue.push(from)
      }
    }
    return useful
  }

  // --- questions -----------------------------------------------------------------------------------------

  /** Without the versions. */
  find(id: string): Vertex | undefined {
    return this.byId.get(id)
  }

  get(id: string): Vertex[] {
    const known = this.find(id)
    return [...(known ? [known] : []), ...(this.versionsOf.get(id) ?? [])]
  }

  /** Whether several vertices are the same node. */
  isOneOfMany({ node }: Vertex): boolean {
    return (this.versionsOf.get(node.id)?.length ?? 0) > (this.byId.has(node.id) ? 0 : 1)
  }

  /** False for calls into plain classes and entities that lead nowhere. */
  isUseful(index: number): boolean {
    return this.useful[index] === 1
  }

  /** Types passed through a method: shown with the node, not as nodes of their own. */
  types(v: Vertex): TypeRef[] {
    return (v.types ??= v.typesOf?.() ?? [])
  }

  /** A name that is not known at all says nothing about another one like it, so each place has its own. */
  private tableId(name: string, at?: Vertex): string {
    return `table:${this.tableKey(name)}${at && /^\$\{[^}]*\}$/.test(name) ? `@${at.node.id}` : ''}`
  }

  /** Tables to show with a node, under the name that is used for all of its spellings. */
  tablesOf(v: Vertex): TableRef[] | undefined {
    const { uses, node } = v
    if (node.kind === 'entity' && node.sub) {
      const id = this.tableId(node.sub)
      return this.tableUsers.has(id) ? [{ id, name: node.sub }] : undefined
    }
    return uses?.map(({ name, op, along }) => {
      const id = this.tableId(name, v)
      return { id, name: this.tableUsers.get(id)?.name ?? name, op, ...(isDynamic(name) ? { uncertain: true } : {}), ...(along ? { along } : {}) }
    })
  }
}
