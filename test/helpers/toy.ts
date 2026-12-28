// A language of a few lines, to see that the map does not depend on Java. Unlike there, functions stand on their own in
// a module, one of them can answer at several addresses, and something runs before it that nobody calls.
//
//   module orders
//   route GET /orders list after login
//   fn list
//     call store.all        a function of another module; "call ?.all" is one on something unknown
//     sql select * from orders
import { CallGraph, type AppliedLink, type Call } from '../../src/core/call-graph'
import type { Code, Comparison, Entrance, EntryPoint, FileVersions, FunctionInfo, OwnerInfo } from '../../src/core/code'
import { differences } from '../../src/core/differences'
import type { Language } from '../../src/core/language'
import { tableUses } from '../../src/core/sql-tables'
import type { UnusedStatement } from '../../src/core/types'
import type { EdgeData, Vertex, Vertices } from '../../src/core/vertices'

interface Step {
  kind: 'call' | 'sql'
  text: string
  line: number
}
interface ToyFunction extends FunctionInfo {
  steps: Step[]
}
interface ToyFile {
  module: Omit<OwnerInfo, 'methods'> & { methods: ToyFunction[] }
  routes: { http: string; path: string; name: string; after: string | undefined }[]
}
type ToyEntry = EntryPoint & { after: ToyFunction | undefined }
type ToyCall = Call<ToyFunction> & { sql?: string; on?: string }

function parse(file: string, text: string): ToyFile {
  const lines = text.trimEnd().split('\n')
  const name = /^module (\w+)/.exec(text)?.[1] ?? ''
  const module: ToyFile['module'] = { id: name, name, fqn: name, file, line: 1, methods: [] }
  const routes: ToyFile['routes'] = []
  lines.forEach((l, i) => {
    const [word, ...rest] = l.trim().split(' ')
    const line = i + 1
    const last = module.methods.at(-1)
    if (word === 'route') routes.push({ http: rest[0] ?? '', path: rest[1] ?? '', name: rest[2] ?? '', after: rest[4] })
    else if (word === 'fn') module.methods.push({ id: `${name}#${rest[0]}()`, name: rest[0] ?? '', owner: module, file, line, start: line, endLine: line, hasBody: true, steps: [] })
    else if (last && (word === 'call' || word === 'sql')) {
      last.steps.push({ kind: word, text: rest.join(' '), line })
      last.endLine = line
    }
  })
  return { module, routes }
}

class ToyCalls extends CallGraph<ToyFunction, ToyCall> {
  protected readonly calls: Map<ToyFunction, ToyCall[]>

  constructor(
    private readonly code: ToyCode,
    map: Vertices,
    links: Map<string, AppliedLink[]>,
  ) {
    super(map, links)
    this.calls = new Map(code.functions.map((f) => [f, f.steps.map((s) => this.resolve(s))]))
    this.build()
  }

  private resolve({ kind, text, line }: Step): ToyCall {
    if (kind === 'sql') return { name: 'sql', line, targets: [], sql: text }
    const [on = '', name = ''] = text.split('.')
    return { name, line, on, targets: this.code.functions.filter((f) => f.owner.name === on && f.name === name) }
  }

  protected function(id: string): ToyFunction | undefined {
    return this.code.functions.find((f) => f.id === id)
  }
  protected vertex(f: ToyFunction): Vertex {
    return this.map.use({ id: `m:${f.id}`, kind: 'service', label: `${f.owner.name}.${f.name}`, file: f.file, line: f.line }, { method: f, leadsToData: this.leadsToData(f) })
  }
  protected isDataAccess(): boolean {
    return false
  }
  protected dataName({ sql }: ToyCall): string | undefined {
    return sql
  }
  protected attach(from: Vertex, f: ToyFunction, { sql, line }: ToyCall, edge: EdgeData, next: () => number): void {
    if (!sql) return
    const uses = tableUses(sql)
    this.map.connect(from, this.map.use({ id: `sql:${f.id}:${next()}`, kind: 'sql', label: sql, file: f.file, line, op: uses.some((u) => u.op === 'write') ? 'write' : 'read' }, { uses }), edge)
  }
  protected attachTarget(): void {}
  protected possibleTargets({ on, name }: ToyCall): ToyFunction[] {
    return on === '?' ? this.code.functions.filter((f) => f.name === name) : []
  }
  protected needsNoCaller(): boolean {
    return false
  }
  protected describe(): { annotations: string[]; supers: string[] } {
    return { annotations: [], supers: [] }
  }
  unusedStatements(): UnusedStatement[] {
    return []
  }
  enter(id: string, entry?: EntryPoint): Entrance | undefined {
    const f = this.function(id)
    const before = this.code.entryPoints.find((e) => e === entry)?.after
    return f && { vertex: this.vertex(f), requests: [], responses: [], ...(before ? { before: [{ vertex: this.vertex(before), via: before.name }] } : {}) }
  }
}

class ToyCode implements Code {
  readonly owners: ToyFile['module'][]
  readonly functions: ToyFunction[]
  readonly entryPoints: ToyEntry[]
  readonly counts = {}

  constructor(readonly files: ToyFile[]) {
    this.owners = files.map((f) => f.module)
    this.functions = this.owners.flatMap((o) => o.methods)
    this.entryPoints = files.flatMap(({ module, routes }) =>
      routes.flatMap(({ http, path, name, after }) => {
        const method = module.methods.find((f) => f.name === name)
        // The function alone would not tell two addresses apart.
        return method ? [{ id: `ep:${method.id} ${http} ${path}`, http, path, pathLiteral: true, method, controller: module, after: module.methods.find((f) => f.name === after) }] : []
      }),
    )
  }

  implementations(id: string): FunctionInfo[] {
    return this.functions.filter((f) => f.id === id)
  }

  connect(map: Vertices, links: Map<string, AppliedLink[]>): ToyCalls {
    return new ToyCalls(this, map, links)
  }

  async compare(files: string[], versions: FileVersions): Promise<Comparison> {
    const partsOf = (f: ToyFile) => f.module.methods.map((m) => ({ id: m.id, name: m.name, file: m.file, line: m.line, text: m.steps.map((s) => `${s.kind} ${s.text}`).join('\n') }))
    const was = files.map((f) => parse(f, versions.before(f) ?? ''))
    const now = await Promise.all(files.map(async (f) => parse(f, (await versions.now(f)) ?? '')))
    const items = differences(was.flatMap(partsOf), now.flatMap(partsOf), (p) => p.id).map(({ change, part: { id, name, file, line } }) => ({ id: `m:${id}`, change, kind: 'service' as const, label: name, file, line, nodes: [`m:${id}`], near: [] }))
    return { items, before: new ToyCode(was).entryPoints, now: new ToyCode(now).entryPoints, others: [] }
  }
}

export const TOY: Language<ToyFile> = {
  files: { sources: /\.toy$/, code: /\.toy$/, editorLanguage: 'toy', projectFiles: ['toy.conf'], isSkipped: (folder) => /(?:^|\/)tests$/.test(folder) },
  open: async () => ({ read: (file, text) => ({ data: parse(file, text) }), close: () => {} }),
  link: (files) => new ToyCode(files),
}
