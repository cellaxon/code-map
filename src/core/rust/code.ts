import type { AppliedLink } from '../call-graph'
import type { Code, Comparison, EntryPoint, FileVersions, FunctionInfo, OwnerInfo } from '../code'
import type { Vertices } from '../vertices'
import { RustCalls } from './calls'
import { isModule, type Program, type RustFunction } from './program'
import { Resolver } from './resolver'
import { Routes, type RustEntry } from './routes'
import { Statements } from './sql'
import { findStarts } from './starts'
import { Texts } from './text'

/** The Rust code of a project. */
export class RustCode implements Code {
  readonly owners: readonly OwnerInfo[]
  readonly entryPoints: readonly RustEntry[]
  readonly counts = {}
  private readonly resolver: Resolver
  private readonly texts: Texts
  private readonly unknown: Map<string, RustFunction>

  constructor(readonly program: Program) {
    this.resolver = new Resolver(program)
    this.texts = new Texts(program, this.resolver)
    this.owners = [...program.modules.values(), ...program.types]
    const routes = new Routes(program, this.resolver, this.texts)
    const handlers = routes.find()
    this.entryPoints = [...handlers, ...findStarts(program, this.resolver, handlers)]
    this.unknown = new Map(routes.unknown.map((f) => [f.id, f]))
  }

  implementations(id: string): FunctionInfo[] {
    const f = this.program.functionById.get(id)
    if (!f) return []
    const all = isModule(f.owner) || f.owner.kind !== 'trait' ? [] : [...new Set(this.program.implementations(f).values())]
    return all.length ? all : [f]
  }

  compare(files: string[], _versions: FileVersions): Promise<Comparison> {
    return Promise.resolve({ items: [], before: [], now: [], others: files })
  }

  connect(map: Vertices, links: Map<string, AppliedLink[]>, entries: readonly EntryPoint[]): RustCalls {
    const handlers = new Set(this.entryPoints.filter((e) => !e.entryType && entries.includes(e)).map((e) => e.method))
    return new RustCalls(this.program, this.resolver, new Statements(this.program, this.resolver, this.texts), handlers, this.unknown, map, links)
  }
}
