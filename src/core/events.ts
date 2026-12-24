// Which methods run when an event is published inside the application.
import { bindingsOf, selfType, type ClassInfo, type MethodInfo, type Program, type RType } from './program'

const PUBLISHERS = new Set([
  'ApplicationEventPublisher', 'ApplicationContext', 'ConfigurableApplicationContext', 'WebApplicationContext', 'ConfigurableWebApplicationContext', 'GenericApplicationContext',
])
const MULTICASTERS = new Set(['ApplicationEventMulticaster', 'SimpleApplicationEventMulticaster'])
const ANNOTATIONS = new Set(['EventListener', 'TransactionalEventListener', 'ApplicationModuleListener'])

export const isPublishing = (type: string, method: string): boolean => (method === 'publishEvent' && PUBLISHERS.has(type)) || (method === 'multicastEvent' && MULTICASTERS.has(type))

interface Listener {
  method: MethodInfo
  /** What it listens for; empty when that could not be read. */
  events: RType[]
}
type Answer = 'yes' | 'maybe' | 'no'

/** Listeners of an event: those that certainly hear it, and those that hear only some events of its type. */
export interface Heard {
  certain: MethodInfo[]
  possible: MethodInfo[]
}

export class Listeners {
  private readonly all: Listener[]

  constructor(private readonly program: Program) {
    this.all = program.classes.flatMap((cls) => (cls.kind === 'interface' || cls.kind === 'annotation' ? [] : this.listenersOf(cls)))
  }

  get methods(): MethodInfo[] {
    return this.all.map((l) => l.method)
  }

  /** `exact`: the event is of this very class, as after `new`, and not of a subclass. */
  of(event: RType, exact: boolean): Heard {
    const certain = new Set<MethodInfo>()
    const possible = new Set<MethodInfo>()
    for (const { method, events } of this.all) {
      const answers = events.map((e) => this.hears(e, event, exact))
      if (answers.includes('yes')) certain.add(method)
      else if (answers.includes('maybe')) possible.add(method)
    }
    return { certain: [...certain], possible: [...possible].filter((m) => !certain.has(m)) }
  }

  private listenersOf(cls: ClassInfo): Listener[] {
    const { program } = this
    const out: Listener[] = []
    for (const method of cls.methods) {
      if (!method.hasBody || !method.annotations.length) continue
      const annotation = program.effectiveAnnotations(method.annotations, cls).find((a) => ANNOTATIONS.has(a.name))
      if (!annotation) continue
      const named = (annotation.args.value ?? annotation.args.classes ?? []).map((c) => c.replace(/\s*\.\s*class$/, ''))
      const types = named.length ? named : method.params.slice(0, 1).map((p) => p.type)
      out.push({ method, events: types.map((t) => payload(program.resolveType(t, cls, method))) })
    }
    // class A implements ApplicationListener<OrderPaid>, itself or through a class it extends
    const event = cls.abstract ? undefined : program.supertypes(cls).find((t) => !t.cls && t.base === 'ApplicationListener')?.args[0]
    if (!event) return out
    for (const t of program.lineage(selfType(cls))) {
      const bindings = bindingsOf(t)
      const takes = (m: MethodInfo): boolean => m.params.length === 1 && sameClass(program.resolveType(m.params[0]?.type ?? '', m.owner, m, bindings), event)
      const method = t.cls?.methods.find((m) => m.name === 'onApplicationEvent' && m.hasBody && takes(m))
      if (!method) continue
      out.push({ method, events: [payload(event)] })
      break
    }
    return out
  }

  private hears(wanted: RType, event: RType, exact: boolean): Answer {
    if (wanted.base === 'Object' && !wanted.cls) return 'yes'
    const as = this.seenAs(event, wanted)
    if (as) {
      const answer = sameArgs(wanted, as, this.program)
      // At run time an object does not know its type arguments, unless it tells them or its class sets them, as in
      // class OrderCreated extends Created<Order>. What Spring does with such an event depends on its version.
      const tells = as !== event || (event.cls && this.program.supertypes(event.cls).some((s) => s.base === 'ResolvableTypeProvider'))
      return answer === 'no' && !tells ? 'maybe' : answer
    }
    // The variable may hold an event of a subclass.
    return !exact && wanted.cls && this.seenAs(wanted, event) ? 'maybe' : 'no'
  }

  /** The type itself or the supertype of it that is of the wanted class, with its type arguments. */
  private seenAs(t: RType, wanted: RType): RType | undefined {
    if (sameClass(t, wanted)) return t
    if (!t.cls) return undefined
    if (wanted.cls) return this.program.lineage(t).find((s) => s.cls === wanted.cls)
    return this.program.supertypes(t.cls).find((s) => sameClass(s, wanted))
  }
}

/** An event that wraps an object which is not one itself. */
const payload = (t: RType): RType => (!t.cls && t.base === 'PayloadApplicationEvent' && t.args[0] ? t.args[0] : t)

function sameClass(a: RType, b: RType): boolean {
  if (a.dims !== b.dims) return false
  if (a.cls || b.cls) return a.cls === b.cls
  return a.base === b.base && (!a.fqn || !b.fqn || a.fqn === b.fqn)
}

/** Listeners of Created<Order> do not hear Created<Customer>. What `new Created<>(x)` holds is not known. */
function sameArgs(wanted: RType, event: RType, program: Program): Answer {
  const answers = wanted.args.map((w, i): Answer => {
    const e = event.args[i]
    if (!isKnown(w) || (isKnown(e) && sameClass(w, e))) return 'yes'
    // Listener<? extends Person> hears of students, Listener<Person> does not: the wildcard is not kept.
    return isKnown(e) && !(e.cls && w.cls && program.isSubclass(e.cls, w.cls)) ? 'no' : 'maybe'
  })
  return answers.find((a) => a === 'no') ?? answers.find((a) => a === 'maybe') ?? 'yes'
}
const isKnown = (t: RType | undefined): t is RType => !!t && !t.typeVar && t.base !== '?'
