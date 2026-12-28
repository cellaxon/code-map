// What the map needs to know about the code of a project, whatever language it is written in. Each language has a
// folder of its own that provides this, and nothing outside of it depends on how: see languages.ts.
import type { AppliedLink } from './call-graph'
import type { ChangedCode, EntryCandidate, ProjectStats, UnusedStatement } from './types'
import type { Vertex, Vertices } from './vertices'

/** What functions belong to: a class, or the module for a function outside of one. */
export interface OwnerInfo {
  /** Stable across runs and unrelated edits: records and the layout of the map refer to it. */
  id: string
  name: string
  /** The name in full. */
  fqn: string
  file: string
  line: number
  methods: readonly FunctionInfo[]
}

export interface FunctionInfo {
  /** `<ID of the owner>#<name>(<types of the parameters>)`: stable like the ID of the owner. */
  id: string
  name: string
  owner: OwnerInfo
  /** Not always the file of the owner. */
  file: string
  /** Of the name; the declaration, with what is written above it, starts at `start`. */
  line: number
  start: number
  endLine: number
  hasBody: boolean
  /** Set for the version of an inherited method that runs on an object of this class. */
  self?: OwnerInfo
}

/** Where the outside gets in. */
export interface EntryPoint {
  /** Stable like the others. It contains the address only where the function alone does not tell entry points apart. */
  id: string
  /** HTTP method, or the entry type in capitals. */
  http: string
  /** For a scheduled method its name and schedule, for a listener what it listens to. */
  path: string
  /** Absent for HTTP endpoints. */
  entryType?: 'scheduler' | 'listener' | 'startup' | 'filter' | 'interceptor'
  /** False when part of the path is an expression rather than a string literal. */
  pathLiteral: boolean
  method: FunctionInfo
  /** The class that handles it: the method may be an inherited one. */
  controller: OwnerInfo
}

/** The code of a project in one language. */
export interface Code {
  readonly owners: readonly OwnerInfo[]
  readonly entryPoints: readonly EntryPoint[]
  readonly counts: ProjectStats['counts']
  /** The functions of which one runs when this one is called: itself, or what implements it. None for code of another language. */
  implementations(id: string): FunctionInfo[]
  /** What differs in some files of this language. */
  compare(files: string[], versions: FileVersions): Promise<Comparison>
  /** Puts everything that can be part of a path on the map. The links are what records add, by the ID of the function that calls. */
  connect(map: Vertices, links: Map<string, AppliedLink[]>, entries: readonly EntryPoint[]): Connected
}

/** Two versions of files. Nothing for a file that there is or was not. */
export interface FileVersions {
  wasmDir: string
  before(file: string): string | undefined
  now(file: string): Promise<string | undefined>
  /** Whether a node is part of the map, which is of the current version. */
  isOnMap(node: string): boolean
}
/** A change, the nodes that stand for it on the map, and functions that it affects without a call. */
export type ChangeItem = Omit<ChangedCode, 'apis'> & { nodes: string[]; near: string[] }
export interface Comparison {
  items: ChangeItem[]
  /** Both empty when the change cannot have to do with them. */
  before: readonly EntryPoint[]
  now: readonly EntryPoint[]
  /** Files that have nothing to do with the map after all. */
  others: string[]
}

/** Where a path starts, and the types that go in and come out. */
export interface Entrance {
  vertex: Vertex
  requests: Vertex[]
  responses: Vertex[]
  /** What runs as part of it although nothing in the code calls it, and what brings it in. */
  before?: { vertex: Vertex; via: string }[]
}

/** The code after it was put on the map. */
export interface Connected {
  /** Nothing for code of another language. */
  enter(id: string, entry?: EntryPoint): Entrance | undefined
  /** Functions that lead to data access but that nothing calls and no path contains. */
  entryCandidates(isReached: (node: string) => boolean): EntryCandidate[]
  unusedStatements(): UnusedStatement[]
}

/** The simple name of something that is written in full. */
const simpleName = (name: string): string => name.slice(Math.max(name.lastIndexOf('.'), name.lastIndexOf(':')) + 1)

/** All code of a project, to look things up. */
export class Codebase {
  private byId?: { owners: Map<string, OwnerInfo>; functions: Map<string, FunctionInfo> }
  readonly owners: readonly OwnerInfo[]
  readonly entryPoints: readonly EntryPoint[]

  constructor(readonly parts: readonly Code[]) {
    this.owners = parts.flatMap((p) => p.owners)
    this.entryPoints = parts.flatMap((p) => p.entryPoints)
  }

  owner(id: string): OwnerInfo | undefined {
    return this.ids().owners.get(id)
  }

  function(id: string): FunctionInfo | undefined {
    return this.ids().functions.get(id)
  }

  /** By ID, full name, or the last part of it. */
  ownersNamed(name: string): OwnerInfo[] {
    const known = this.owner(name)
    if (known) return [known]
    const full = this.owners.filter((o) => o.fqn === name)
    if (full.length) return full
    const simple = simpleName(name)
    return this.owners.filter((o) => o.name === simple && (simple === name || (o.fqn.endsWith(name) && /[.:]/.test(o.fqn.at(-name.length - 1) ?? ''))))
  }

  /** The innermost function around a line. */
  functionAt(file: string, line: number): FunctionInfo | undefined {
    let best: FunctionInfo | undefined
    for (const { methods } of this.owners) {
      for (const m of methods) {
        if (m.file === file && line >= m.start && line <= m.endLine && (!best || m.endLine - m.start < best.endLine - best.start)) best = m
      }
    }
    return best
  }

  /** What is declared at a line. */
  ownerAt(file: string, line: number): OwnerInfo | undefined {
    return this.owners.find((o) => o.file === file && o.line === line)
  }

  implementations(id: string): FunctionInfo[] {
    return this.parts.flatMap((p) => p.implementations(id))
  }

  private ids(): NonNullable<Codebase['byId']> {
    if (this.byId) return this.byId
    const byId = (this.byId = { owners: new Map<string, OwnerInfo>(), functions: new Map<string, FunctionInfo>() })
    for (const o of this.owners) {
      byId.owners.set(o.id, o)
      for (const m of o.methods) byId.functions.set(m.id, m)
    }
    return byId
  }
}
