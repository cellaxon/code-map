// The map as it is sent to the webview, the MCP tools and the CLI. Plain data only: the webview
// imports these types, so nothing here may depend on Node.

/** Functions outside of a class are a handler, or a service or dao after the name of their module, or a function. The last three only occur in the list of changed code. */
export type NodeKind = 'endpoint' | 'controller' | 'handler' | 'service' | 'component' | 'class' | 'function' | 'dao' | 'mapper' | 'repository' | 'sql' | 'external' | 'dto' | 'entity' | 'table' | 'unknown' | 'type' | 'module' | 'constant'
export type Operation = 'read' | 'write' | 'unknown'
export type RecordStatus = 'ok' | 'stale' | 'broken'

/** Remarks on a node or an edge. The text shown for each lives in shared/messages.ts. */
export type Note =
  | 'pathConstant'
  | 'multipleImpl'
  /** Certain: the object comes out of a collection, which may hold any implementation. */
  | 'anyImpl'
  | 'overload'
  | 'ambiguousClass'
  | 'noImpl'
  | 'depthLimit'
  | 'missingSource'
  | 'unknownReceiver'
  /** Certain: a listener hears an event that is published here. */
  | 'event'
  | 'eventSubtype'
  | 'unknownEvent'
  | 'sqlNotFound'
  | 'entityNotFound'
  | 'jdbc'
  | 'querydsl'
  /** Certain: a request to another service. */
  | 'httpCall'
  /** Certain: something is sent that another program receives. */
  | 'message'
  /** Certain: the method listens to the topic or queue that something is sent to. */
  | 'received'
  /** Certain: a controller of another module of the project handles the request. */
  | 'handledHere'
  | 'query'
  | 'derivedQuery'
  | 'inheritedMethod'
  /** A method that comes with MyBatis-Plus. */
  | 'builtInMethod'
  /** A default method of an interface that the mapper or repository extends. */
  | 'inheritedDefault'
  | 'entity'
  | 'assumedTable'

export interface TypeRef {
  id: string
  kind: NodeKind
  label: string
  file: string
  line: number
}

/** A table as a node uses it. */
export interface TableRef {
  /** Node ID of the table. */
  id: string
  name: string
  /** Absent on an entity, which only stands for the table. */
  op?: 'read' | 'write'
  /** The name is put together while the program runs. */
  uncertain?: boolean
  /** May change together with the table of an entity, through a relation. */
  along?: boolean
}

export interface FlowNode extends TypeRef {
  depth: number
  /** Package, file, table name, candidate names or, of a call to another service, what is asked for. */
  sub?: string
  note?: Note
  op?: Operation
  /** It is @Transactional: what is set besides, such as "readOnly", or empty. */
  tx?: string
  io?: 'request' | 'response'
  uncertain?: boolean
  /** 'agent' marks what was added on top of the static analysis, by an agent or a person. */
  source?: 'agent'
  annId?: string
  stale?: boolean
  confirmed?: boolean
  types?: TypeRef[]
  /** Tables of a statement, a repository method or an entity. Absent on a statement whose SQL could not be read. */
  tables?: TableRef[]
}

export interface FlowEdge {
  from: string
  to: string
  line?: number
  uncertain?: boolean
  note?: Note
  io?: 'request' | 'response'
  op?: Operation
  source?: 'agent'
  annId?: string
  stale?: boolean
  confirmed?: boolean
  /** Name of what brings this edge into the path without being called: an added entry point, for example. */
  via?: string
}

export interface Flow {
  nodes: FlowNode[]
  edges: FlowEdge[]
}

export interface EndpointInfo {
  id: string
  /** HTTP method, 'ANY', or the type of another entry point in capitals, such as 'SCHEDULER'. */
  http: string
  path: string
  pathLiteral: boolean
  handler: string
  file: string
  line: number
  source?: 'agent'
  annId?: string
  stale?: boolean
  confirmed?: boolean
  nodes: number
  writes: boolean
  uncertain: boolean
  /** The path arrives at a SQL statement or an entity. */
  data: boolean
}

export interface EntryCandidate {
  id: string
  class: string
  method: string
  file: string
  line: number
  annotations: string[]
  supers: string[]
  reaches: string[]
  reachCount: number
}
export interface UncertainItem {
  label: string
  note: Note
  file: string
  line: number
  detail?: string
  /** Other calls that may lead to the same implementations. They are not listed on their own. */
  also?: { file: string; line: number }[]
  /** The others are on the same bean, so that one link settles all of them. */
  sameBean?: true
}
export interface UnusedStatement {
  statement: string
  file: string
  line: number
}
export interface FileProblem {
  file: string
  /** read: not analysed at all. syntax, encoding: analysed, but parts may be missing. */
  reason: 'read' | 'syntax' | 'encoding'
  line?: number
  detail?: string
}

export interface Gaps {
  entryCandidates: EntryCandidate[]
  uncertain: UncertainItem[]
  /** Record IDs. */
  broken: string[]
  stale: string[]
  files: FileProblem[]
  /** Not counted as a gap: SQL that nothing calls. */
  unusedStatements: UnusedStatement[]
}
export const openGaps = (g: Gaps): number => g.entryCandidates.length + g.uncertain.length + g.broken.length + g.stale.length + g.files.length

/** A record as shown to people: method IDs are kept, evidence points at the current line. */
export interface RecordInfo {
  id: string
  /** checked: someone looked at a gap and found nothing to add. It is stale when that gap is not there any more. */
  type: 'entry' | 'link' | 'checked'
  status: RecordStatus
  file: string
  line: number
  snippet: string
  note: string
  addedBy: 'agent' | 'human'
  addedAt: string
  confirmed?: boolean
  confirmedAt?: string
  entryType?: string
  name?: string
  /** Of a class if someone looked at a gap about the class itself. */
  method?: string
  /** The gaps about a class that need nothing. */
  gaps?: string[]
  appliesTo?: string[]
  from?: string
  to?: string
}

export interface ProjectStats {
  endpoints: number
  files: number
  /** What else the code consists of, in the order in which to show it. */
  counts: Partial<Record<'classes' | 'mapperXml' | 'modules' | 'functions', number>>
}

export interface ProjectSummary {
  /** Name of the analysed folder, not its path. */
  name: string
  stats: ProjectStats
  endpoints: EndpointInfo[]
  gaps: Gaps
  annotations: RecordInfo[]
  /** The record file exists but could not be used, or only in part. */
  storeProblem?: 'unreadable' | 'version' | 'invalidEntries'
}

/** SQL as the code has it. */
export interface SqlText {
  /** Of a part that a statement includes; nothing for the statement itself. */
  name?: string
  jpql?: true
  text: string
  file: string
  line: number
}

export type EndpointRef = Pick<EndpointInfo, 'id' | 'http' | 'path'>

/** A table and who uses it. */
export interface TableInfo {
  id: string
  name: string
  uncertain?: boolean
  /** Statements and repository methods; what writes comes first. */
  uses: (TypeRef & { sub?: string; op: 'read' | 'write'; along?: boolean })[]
  /** APIs whose path uses the table; what writes comes first. */
  reach: (EndpointRef & { op: 'read' | 'write'; /** Only together with another table. */ along?: boolean; /** The first of these uses in its path. */ node: string })[]
}

/** Code that differs from an earlier version. */
export interface ChangedCode extends TypeRef {
  /** The ID is empty when no node of the map stands for it. */
  id: string
  change: 'added' | 'changed' | 'removed'
  /** Names of the fields, when it is about those of a class. */
  detail?: string
  /** How many APIs it affects. */
  apis: number
}
export interface AffectedApi extends EndpointRef {
  writes: boolean
  /** moved: it is called in another way than before, see `was`. */
  state?: 'added' | 'moved'
  was?: string
  /** Affected only if an uncertain connection holds. */
  uncertain?: boolean
  /** The changes on its path, as indices into the list of changed code. */
  by: number[]
  /** The first of them in its path. */
  node?: string
}
/** Nodes to mark on the map. */
export interface Marks {
  changed: string[]
  /** They call changed code that has no node of its own. */
  near: string[]
}
export interface Impact {
  /** The branch it is compared with, or empty for the last commit. */
  base: string
  /** Branches to choose from. */
  bases: string[]
  apis: AffectedApi[]
  removed: EndpointRef[]
  code: ChangedCode[]
  /** Changed files that are not analysed. */
  others: string[]
  marks: Marks
}

/** Code that is part of some path, found by name. */
export interface FoundCode {
  /** At most as many as asked for, best matches first. */
  items: (TypeRef & { sub?: string })[]
  total: number
}

/** The method around a cursor position and what passes through it. */
export interface MethodHit {
  /** Node ID. */
  id: string
  label: string
  /** Endpoints this method handles. */
  handles: EndpointRef[]
  /** Endpoints whose path contains this method. */
  reach: EndpointRef[]
}

/** A method that handles an endpoint, to put a link above it. */
export interface MethodLine {
  name: string
  /** Of the name, and where the declaration with its annotations starts. */
  line: number
  start: number
}

/** How far an analysis has come. */
export type Progress =
  | { phase: 'scan'; folders: number; files: number; at: string }
  /** `done` of `total` new or changed files have been read; `at` is the one being parsed. */
  | { phase: 'read'; done: number; total: number; at: string }
  | { phase: 'build'; files: number }
