// Which other tables change when JPA saves or removes an entity: through cascades, join tables and collections.
import { stringValue } from './endpoints'
import type { AnnotationData, RelationData } from './model'
import { bindingsOf, selfType, type ClassInfo, type Program, type RType } from './program'
import type { SqlTable } from '../sql-tables'
import { entityIn, snakeCase, type Tables } from './tables'

/** `save` is that of a repository, which persists a new entity and merges a known one. */
export type Change = 'save' | 'persist' | 'merge' | 'remove'

/** Values of cascade, and of Hibernate's own @Cascade, that pass a change on. */
const PASSED_ON: Record<Change, ReadonlySet<string>> = {
  save: new Set(['ALL', 'PERSIST', 'MERGE', 'SAVE_UPDATE']),
  persist: new Set(['ALL', 'PERSIST']),
  merge: new Set(['ALL', 'MERGE']),
  remove: new Set(['ALL', 'REMOVE', 'DELETE', 'DELETE_ORPHAN']),
}

interface Relation {
  kind: string
  name: string
  target: ClassInfo | undefined
  annotations: Map<string, AnnotationData>
  at: { file: string; line: number }
}

/** What a repository method does to the entity itself; bulk statements and queries pass nothing on. */
export function repositoryChange(name: string): Change | undefined {
  if (/^save(All)?(AndFlush)?$/.test(name)) return 'save'
  // Methods such as deleteByName load the entities and remove them one by one.
  return /^(delete|remove)/.test(name) && !name.endsWith('InBatch') ? 'remove' : undefined
}

export class Cascades {
  private readonly relations = new Map<ClassInfo, Relation[]>()
  private readonly known = new Map<string, SqlTable[]>()

  constructor(
    private readonly program: Program,
    private readonly tables: Tables,
  ) {}

  /** Tables that may change along with that of the entity. */
  along(entity: ClassInfo, change: Change): SqlTable[] {
    const key = `${change}:${entity.id}`
    let found = this.known.get(key)
    if (!found) {
      const out = new Map<string, SqlTable>()
      this.follow(entity, change, out)
      out.delete(this.tables.ofEntity(entity)?.name.toLowerCase() ?? '')
      this.known.set(key, (found = [...out.values()]))
    }
    return found
  }

  private follow(start: ClassInfo, first: Change, out: Map<string, SqlTable>): void {
    const add = (name: string | undefined, at?: Relation['at']): void => {
      if (name && !out.has(name.toLowerCase())) out.set(name.toLowerCase(), { name, op: 'write', along: true, ...(at ? { at } : {}) })
    }
    const steps = [{ cls: start, change: first }]
    const go = (cls: ClassInfo, change: Change): void => {
      if (!steps.some((s) => s.cls === cls && s.change === change)) steps.push({ cls, change })
    }
    for (const { cls, change } of steps) {
      for (const r of this.relationsOf(cls)) {
        const { target } = r
        const own = r.annotations.get(r.kind)
        if (r.kind === 'ElementCollection') {
          add(this.named(r.annotations.get('CollectionTable')) ?? snakeCase(`${this.tables.entityName(cls)}_${r.name}`), r.at)
          continue
        }
        // The side that names the other in mappedBy leaves the rows that connect the two alone.
        if (!own?.args.mappedBy) {
          const joinTable = r.annotations.get('JoinTable')
          const column = r.annotations.get('JoinColumn') ?? r.annotations.get('JoinColumns')
          if (joinTable || r.kind === 'ManyToMany' || (r.kind === 'OneToMany' && !column)) {
            const owner = this.tables.ofEntity(cls)
            add(this.named(joinTable) ?? (owner ? snakeCase(`${owner.name}_${r.name}`) : undefined), r.at)
          } else if (r.kind === 'OneToMany' && target && column?.args.updatable?.[0] !== 'false') add(this.tables.ofEntity(target)?.name)
        }
        const passed = [...(own?.args.cascade ?? []), ...(r.annotations.get('Cascade')?.args.value ?? [])].some((c) => PASSED_ON[change].has(c.slice(c.lastIndexOf('.') + 1).trim()))
        // Orphans are removed with their owner, and when a saved owner no longer has them.
        const orphans = own?.args.orphanRemoval?.[0] === 'true' && change !== 'persist'
        if (!target || (!passed && !orphans)) continue
        add(this.tables.ofEntity(target)?.name)
        if (passed) go(target, change)
        if (orphans) go(target, 'remove')
      }
    }
  }

  /** The name given to a join or collection table, or undefined for the default one. */
  private named(a: AnnotationData | undefined): string | undefined {
    const text = (key: string): string => (a?.args[key]?.[0] ? stringValue(a.args[key][0]).text : '')
    const name = text('name')
    return name ? (text('schema') ? `${text('schema')}.${name}` : name) : undefined
  }

  /** Relations of an entity, with those of the classes it extends and of the values embedded in it. */
  private relationsOf(cls: ClassInfo): Relation[] {
    let found = this.relations.get(cls)
    if (!found) this.relations.set(cls, (found = this.collect(selfType(cls), new Set())))
    return found
  }

  private collect(type: RType, seen: Set<ClassInfo>): Relation[] {
    if (!type.cls || seen.has(type.cls)) return []
    seen.add(type.cls)
    const { program } = this
    return program.lineage(type).flatMap((t) => {
      const { cls } = t
      if (!cls || cls.kind === 'interface') return []
      const own = (cls.relations ?? []).map((r) => this.relation(r, cls, t))
      const embedded = Object.values(cls.fields).flatMap((text) => {
        const value = program.resolveType(text, cls, undefined, bindingsOf(t))
        return value.cls && program.hasAnnotation(value.cls, 'Embeddable') ? this.collect(value, seen) : []
      })
      return [...own, ...embedded]
    })
  }

  private relation(r: RelationData, cls: ClassInfo, t: RType): Relation {
    const annotations = new Map(this.program.effectiveAnnotations(r.annotations, cls).map((a) => [a.name, a]))
    const given = annotations.get(r.kind)?.args.targetEntity?.[0]?.replace(/\.class$/, '')
    const target = given ? this.program.resolveName(given, cls).cls : entityIn(this.program.resolveType(r.type, cls, undefined, bindingsOf(t)))
    return { kind: r.kind, name: r.name, target: target ?? undefined, annotations, at: { file: cls.file, line: r.line } }
  }
}
