import type { ClassInfo, MethodInfo, Program } from './program'
import type { ResolvedCall, Resolver } from './resolver'

/**
 * An inherited method that calls methods of its own object does something else for each class: save() of a
 * common base class ends in the repository that the class hands it. Where it is known which class the object
 * has, such a method is followed as the version for that class (`self`).
 */
export class Versions {
  /** Every method with a body, and the versions of those that need them. */
  readonly calls = new Map<MethodInfo, ResolvedCall[]>()
  private readonly made = new Map<MethodInfo, Map<ClassInfo, MethodInfo>>()
  private readonly replaced = new Map<ClassInfo, Set<string>>()
  private readonly varying: Set<MethodInfo>

  constructor(
    private readonly program: Program,
    private readonly resolver: Resolver,
    /** Where paths start: nobody calls these, so their versions are not found on the way. */
    starts: { method: MethodInfo; controller: ClassInfo }[],
  ) {
    for (const cls of program.classes) for (const m of cls.methods) if (m.hasBody) this.calls.set(m, resolver.calls(m))
    this.varying = this.findVarying()
    for (const { method, controller } of starts) this.of(method, controller)
    // Goes on with the versions that are added on the way.
    for (const [m, calls] of this.calls) this.calls.set(m, calls.map((c) => this.settle(c)))
  }

  /** The method as it runs on an object of a class. */
  of(m: MethodInfo, self: ClassInfo | undefined): MethodInfo {
    if (!self || self === m.owner || !this.varying.has(m)) return m
    let versions = this.made.get(m)
    if (!versions) this.made.set(m, (versions = new Map()))
    let version = versions.get(self)
    if (!version) {
      versions.set(self, (version = { ...m, self }))
      this.calls.set(version, this.resolver.calls(version))
    }
    return version
  }

  private settle(call: ResolvedCall): ResolvedCall {
    const { selves, choice } = call
    if (!selves?.size && !choice) return call
    return {
      ...call,
      targets: call.targets.map((t) => this.of(t, selves?.get(t))),
      ...(choice ? { choice: { ...choice, methods: new Map([...choice.methods].map(([c, list]) => [c, list.map((t) => this.of(t, c))])) } } : {}),
    }
  }

  /** Names of the methods that some class below has its own version of. */
  private replacedBelow(cls: ClassInfo): Set<string> {
    let names = this.replaced.get(cls)
    if (!names) {
      names = new Set(this.program.implementersOf(cls).flatMap((c) => c.methods.filter((m) => m.hasBody && !m.fixed && m.name !== '<init>').map((m) => m.name)))
      this.replaced.set(cls, names)
    }
    return names
  }

  private findVarying(): Set<MethodInfo> {
    const callers = new Map<MethodInfo, MethodInfo[]>()
    const out = new Set<MethodInfo>()
    for (const [m, calls] of this.calls) {
      if (!this.program.implementersOf(m.owner).length) continue
      calls.forEach((c, i) => {
        const obj = m.calls[i]?.obj
        const own = !obj || obj.k === 'this' || obj.k === 'super'
        if (own) {
          for (const t of c.targets) callers.set(t, [...(callers.get(t) ?? []), m])
          if (this.replacedBelow(m.owner).has(c.name)) out.add(m)
        }
        // The class below says what the type parameters stand for.
        const { terminal: t } = c
        const open = c.unknownReceiver || c.noImpl || c.doubt || (t && (t.kind === 'jdbc' || t.kind === 'plus') && !t.entity)
        if (open && m.owner.typeParams.length) out.add(m)
      })
    }
    for (const m of out) for (const c of callers.get(m) ?? []) out.add(c)
    return out
  }
}
