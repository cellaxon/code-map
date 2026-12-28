import type { AppliedLink } from '../call-graph'
import type { Code, Comparison, FileVersions, FunctionInfo, OwnerInfo } from '../code'
import type { ProjectStats } from '../types'
import type { Vertices } from '../vertices'
import { RustCalls } from './calls'
import { compareRust } from './changes'
import { Places } from './place'
import { isModule, type Program, type RustFunction } from './program'
import { Resolver } from './resolver'
import { Routes, type RustEntry } from './routes'
import { Statements } from './sql'
import { findStarts } from './starts'
import { Texts } from './text'

export type FunctionKind = 'handler' | 'service' | 'dao' | 'function'
const SERVICE = /(?:Service|UseCase|Manager|Facade)(?:Impl)?$|(?:^|_)(?:services?|usecases?)$/
const STORE = /(?:Repository|Repo|Dao|Store)(?:Impl)?$|(?:^|_)(?:repositor(?:y|ies)|repos?|dao|store|db|queries)$/i

/** The Rust code of a project. */
export class RustCode implements Code {
  readonly owners: readonly OwnerInfo[]
  readonly entryPoints: readonly RustEntry[]
  readonly counts: ProjectStats['counts']
  readonly resolver: Resolver
  private readonly statements: Statements
  private readonly handlers: Set<RustFunction>
  private readonly unknown: Map<string, RustFunction>

  constructor(readonly program: Program) {
    this.resolver = new Resolver(program)
    const places = new Places(program, this.resolver)
    const texts = new Texts(program, this.resolver, places)
    this.statements = new Statements(program, this.resolver, places, texts)
    const written = [...program.modules.values()].filter((m) => !m.data.made)
    this.counts = { modules: written.length, functions: program.functions.length }
    this.owners = [...written, ...program.types.filter((t) => !t.module.data.made)]
    const routes = new Routes(program, this.resolver, texts)
    const handlers = routes.find()
    this.handlers = new Set(handlers.map((h) => h.method))
    this.entryPoints = [...handlers, ...findStarts(program, this.resolver, handlers)]
    this.unknown = new Map(routes.unknown.map((f) => [f.id, f]))
  }

  implementations(id: string): FunctionInfo[] {
    const f = this.program.functionById.get(id)
    if (!f) return []
    const all = isModule(f.owner) || f.owner.kind !== 'trait' ? [] : [...new Set(this.program.implementations(f).values())]
    return all.length ? all : [f]
  }

  /** What a function is on the map: a function outside of a type goes by the name of its module. */
  kindOf(f: RustFunction): FunctionKind {
    if (this.handlers.has(f)) return 'handler'
    if (STORE.test(f.owner.name) || (f.hasBody && this.resolver.calls(f).some((c) => this.statements.of(c)))) return 'dao'
    return SERVICE.test(f.owner.name) ? 'service' : 'function'
  }

  compare(files: string[], versions: FileVersions): Promise<Comparison> {
    return compareRust(this, files, versions)
  }

  connect(map: Vertices, links: Map<string, AppliedLink[]>): RustCalls {
    return new RustCalls(this.program, this.resolver, this.statements, (f) => this.kindOf(f), this.unknown, map, links)
  }
}
