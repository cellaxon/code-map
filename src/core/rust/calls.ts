import { CallGraph, type AppliedLink } from '../call-graph'
import type { Entrance } from '../code'
import type { TypeRef } from '../types'
import type { EdgeData, NodeData, Vertex, Vertices } from '../vertices'
import { isModule, type Program, type RType, type RustFunction, type TypeInfo } from './program'
import type { Resolver, RustCall } from './resolver'
import type { Statements } from './sql'

/** Extractors that hand on something of the program instead of something of the request. */
const NOT_A_SPEC = new Set(['State', 'Extension', 'Arc', 'fn'])
const SERVICE = /(?:Service|UseCase|Manager|Facade)(?:Impl)?$|(?:^|_)(?:services?|usecases?)$/
const STORE = /(?:Repository|Repo|Dao|Store)(?:Impl)?$|(?:^|_)(?:repositor(?:y|ies)|repos?|dao|store|db|queries)$/i

/** The calls of a Rust project on the map, and the SQL they run. */
export class RustCalls extends CallGraph<RustFunction, RustCall> {
  protected readonly calls = new Map<RustFunction, RustCall[]>()
  private readonly byFunction = new Map<RustFunction, Vertex>()
  /** Types that do something, or lead to what does. */
  private readonly working = new Map<TypeInfo, boolean>()

  constructor(
    private readonly program: Program,
    private readonly resolver: Resolver,
    private readonly statements: Statements,
    /** Handlers, and among them those that are not in the code. */
    private readonly handlers: Set<RustFunction>,
    private readonly unknown: Map<string, RustFunction>,
    map: Vertices,
    links: Map<string, AppliedLink[]>,
  ) {
    super(map, links)
    // What is handed to a router is an entry point, and not called where the router is built.
    for (const f of program.functions) if (f.hasBody) this.calls.set(f, resolver.calls(f).filter((_, i) => !resolver.of(f).isKept(i)))
    this.build()
  }

  enter(id: string): Entrance | undefined {
    const f = this.function(id) ?? this.unknown.get(id)
    if (!f) return undefined
    const specs = (types: (RType | undefined)[]): Vertex[] => distinct(types.flatMap((t) => this.specs(t))).map((t) => this.map.use(this.typeNode(t)))
    const { params, ret, returns } = f.data
    const scope = this.program.scopeOf(f)
    const result = this.program.type(ret, scope)
    const said = specs([result])
    return {
      vertex: this.vertex(f),
      requests: specs(params.map((p) => this.program.type(p, scope))),
      // "impl IntoResponse" says nothing, but what is returned may.
      responses: said.length ? said : specs(returns.map((r) => this.resolver.of(f).typeOf(r))),
    }
  }

  // --- facts about functions -----------------------------------------------------------------------------------

  protected function(id: string): RustFunction | undefined {
    return this.program.functionById.get(id)
  }

  /** A statement always belongs to the function that runs it. */
  protected isDataAccess(): boolean {
    return false
  }

  protected dataName(call: RustCall): string | undefined {
    return this.statements.of(call)?.label
  }

  protected override hasNoImplementation(call: RustCall): boolean {
    return !!call.noImpl
  }

  protected describe({ data, impl, owner }: RustFunction): { annotations: string[]; supers: string[] } {
    const trait = impl?.trait?.name
    return { annotations: (data.attributes ?? []).map((a) => `#[${a}]`), supers: trait ? [trait] : isModule(owner) ? [] : [...new Set(owner.impls.flatMap((i) => i.trait?.name ?? []))] }
  }

  /** A function of a trait that every type has a version of its own of. */
  protected needsNoCaller(f: RustFunction): boolean {
    if (isModule(f.owner) || f.owner.kind !== 'trait') return false
    const all = [...this.program.implementations(f).values()]
    return all.length > 0 && !all.includes(f)
  }

  unusedStatements(): [] {
    return []
  }

  protected possibleTargets(c: RustCall): RustFunction[] {
    if (!c.unknownReceiver) return []
    const trait = c.on && this.program.strip(c.on)?.name
    return (this.program.methodsByName.get(c.name) ?? []).filter((f) => f.data.method && f.data.params.length === c.data.args.length && (!trait || (!isModule(f.owner) && f.owner.impls.some((i) => i.trait?.name === trait))))
  }

  // --- building --------------------------------------------------------------------------------------------------

  private kindOf(f: RustFunction): 'controller' | 'service' | 'dao' | 'class' {
    if (this.handlers.has(f)) return 'controller'
    const { name } = f.owner
    if (STORE.test(name) || this.calls.get(f)?.some((c) => this.statements.of(c))) return 'dao'
    return SERVICE.test(name) ? 'service' : 'class'
  }

  protected vertex(f: RustFunction): Vertex {
    const known = this.byFunction.get(f)
    if (known) return known
    const kind = this.kindOf(f)
    const missing = this.unknown.has(f.id)
    const { owner } = f
    const node: NodeData = {
      id: `m:${f.id}`,
      kind,
      label: missing ? f.data.name : `${owner.name}.${f.name}`,
      sub: isModule(owner) ? parentOf(owner.fqn) : owner.module.fqn,
      file: f.file,
      line: f.line,
      ...(missing ? { uncertain: true, note: 'missingSource' as const } : {}),
    }
    const v = this.map.use(node, { method: f, leadsToData: this.leadsToData(f), isPlain: kind === 'class' || (kind !== 'controller' && isModule(owner)), typesOf: () => this.typesOf(f) })
    this.byFunction.set(f, v)
    return v
  }

  protected attach(from: Vertex, f: RustFunction, call: RustCall, edge: EdgeData, next: () => number): void {
    const s = this.statements.of(call)
    if (!s) return
    const { api, sql, tables, op, label, file } = s
    const found = sql === undefined ? { uncertain: true, note: 'sqlNotFound' as const } : {}
    const node: NodeData = file
      ? { id: `sql:${file}`, kind: 'sql', label, sub: file.slice(file.lastIndexOf('/') + 1), file, line: 1, ...(op ? { op } : {}) }
      : { id: `sql:${f.id}:${next()}`, kind: 'sql', label, sub: api, file: f.file, line: call.line, ...(op ? { op } : {}), ...found }
    this.map.connect(from, this.map.use(node, sql === undefined ? {} : { uses: tables }), { ...edge, ...found })
  }

  /** Nothing stands for a statement without being a function with a body. */
  protected attachTarget(): void {}

  // --- specifications ------------------------------------------------------------------------------------------------

  private typeNode(t: TypeInfo): NodeData {
    return { id: `dto:${t.id}`, kind: 'dto', label: t.name, sub: t.module.fqn, file: t.file, line: t.line }
  }

  /** The types of the project that are named in a type and only hold data. */
  private specs(t: RType | undefined, depth = 0): TypeInfo[] {
    if (!t || depth > 8 || NOT_A_SPEC.has(t.name)) return []
    // What goes wrong is not what is asked for.
    const args = (t.name === 'Result' && !t.item ? t.args.slice(0, 1) : t.args).flatMap((a) => this.specs(a, depth + 1))
    const { item } = t
    const isData = item && (item.kind === 'struct' || item.kind === 'enum') && !isExtractor(item) && !this.isWorking(item, 0)
    return isData ? [item, ...args] : args
  }

  private isWorking(t: TypeInfo, depth: number): boolean {
    const known = this.working.get(t)
    if (known !== undefined || depth > 6) return known ?? false
    this.working.set(t, false)
    const holds = Object.values(t.data.fields ?? {}).some((f) => {
      const type = this.program.strip(this.program.type(f, { module: t.module }))
      return !!type && (type.item?.kind === 'trait' || /(?:Pool|Client|Connection)$/.test(type.name) || (type.item ? this.isWorking(type.item, depth + 1) : false))
    })
    const is = holds || t.kind === 'trait' || (!t.data.derives?.some((d) => /^(?:Serialize|Deserialize|FromRow|ToSchema)$/.test(d)) && t.methods.some((f) => f.data.method && this.leadsToData(f)))
    this.working.set(t, is)
    return is
  }

  private typesOf(f: RustFunction): TypeRef[] {
    const scope = this.program.scopeOf(f)
    const all = distinct([...f.data.params, ...(f.data.ret ? [f.data.ret] : [])].flatMap((t) => this.specs(this.program.type(t, scope))))
    return all.map((t) => {
      const { id, kind, label, file, line } = this.typeNode(t)
      return { id, kind, label, file, line }
    })
  }
}

const distinct = <T>(list: T[]): T[] => [...new Set(list)]
const parentOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf('::')))
/** It is taken out of a request, and holds what the program makes of it. */
export const isExtractor = (t: TypeInfo): boolean => t.impls.some((i) => /^(?:Optional)?FromRequest(?:Parts)?$/.test(i.trait?.name ?? ''))
