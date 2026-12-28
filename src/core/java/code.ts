import type { AppliedLink } from '../call-graph'
import type { Code, Comparison, EntryPoint, FunctionInfo, FileVersions } from '../code'
import type { Vertices } from '../vertices'
import { JavaCalls } from './calls'
import { compareJava } from './changes'
import { findEndpoints, type Handler } from './endpoints'
import type { ClassInfo, Program } from './program'
import { findTriggers } from './triggers'

export const entryPointsOf = (program: Program): Handler[] => [...findEndpoints(program), ...findTriggers(program)]

/** The Java code of a project. */
export class JavaCode implements Code {
  readonly owners: readonly ClassInfo[]
  readonly entryPoints: readonly Handler[]
  readonly counts: { classes: number; mapperXml: number }

  constructor(readonly program: Program) {
    this.owners = program.classes
    this.counts = { classes: program.classes.length, mapperXml: program.namespaces.size }
    this.entryPoints = entryPointsOf(program)
  }

  implementations(id: string): FunctionInfo[] {
    const { program } = this
    const m = program.methodById.get(id)
    if (!m) return []
    const role = program.role(m.owner)
    // A mapper or a repository is implemented by its library.
    if (m.hasBody || role === 'mapper' || role === 'repository') return [m]
    const signature = id.slice(id.indexOf('#'))
    const found = program.implementersOf(m.owner).flatMap((c) => c.methods.filter((x) => x.hasBody && x.id.endsWith(signature)))
    return found.length ? found : [m]
  }

  compare(files: string[], versions: FileVersions): Promise<Comparison> {
    return compareJava(this, files, versions)
  }

  connect(map: Vertices, links: Map<string, AppliedLink[]>, entries: readonly EntryPoint[]): JavaCalls {
    const wanted = new Set(entries)
    return new JavaCalls(this.program, map, links, this.entryPoints.filter((e) => wanted.has(e)))
  }
}
