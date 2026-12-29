// Which tables a statement, a query or an entity means.
import { stringValue } from './endpoints'
import { includedSql, scriptSql } from './extract-mapper'
import type { AnnotationData } from './model'
import { plusTableName } from './mybatis-plus'
import type { ClassInfo, MethodInfo, Program, RType, Statement } from './program'
import { distinctTables, isDynamic, lastPart, tableUses, type SqlTable } from '../sql-tables'

export interface EntityTable {
  name: string
  /** Not written in the source: the name Spring Boot gives by default. */
  assumed?: boolean
  at: { file: string; line: number }
}

export const snakeCase = (name: string): string => name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase()

export class Tables {
  private readonly entityTables = new Map<ClassInfo, EntityTable | null>()
  private entities?: Map<string, ClassInfo>

  constructor(private readonly program: Program) {}

  // --- entities --------------------------------------------------------------------------------------------

  ofEntity(cls: ClassInfo): EntityTable | null {
    let known = this.entityTables.get(cls)
    if (known === undefined) {
      this.entityTables.set(cls, null) // breaks cycles
      this.entityTables.set(cls, (known = this.findEntityTable(cls)))
    }
    return known
  }

  private annotation(cls: ClassInfo, name: string): AnnotationData | undefined {
    return this.program.effectiveAnnotations(cls.annotations, cls).find((a) => a.name === name)
  }

  private findEntityTable(cls: ClassInfo): EntityTable | null {
    const at = { file: cls.file, line: cls.line }
    const plus = this.annotation(cls, 'TableName')
    const own = plus?.args.value?.[0] ? stringValue(plus.args.value[0]).text : ''
    const schema = plus?.args.schema?.[0] ? `${stringValue(plus.args.schema[0]).text}.` : ''
    if (own) return { name: schema + own, at }
    const table = this.annotation(cls, 'Table')
    const written = (table?.args.name ?? table?.args.value)?.[0]
    if (written) return { name: stringValue(written).text, at }
    const entity = this.annotation(cls, 'Entity')
    const other = !table && !entity ? this.findStore(cls) : null
    if (other) return other
    if (!table && !entity) return plus || this.program.isPlusEntity(cls) ? { name: schema + plusTableName(cls), assumed: true, at } : null
    // Without a table of its own, a subclass shares that of the class it extends, unless told otherwise.
    const parent = this.program.supertypes(cls).find((s) => s.cls && this.annotation(s.cls, 'Entity'))?.cls
    if (!table && parent) {
      const strategy = this.annotation(parent, 'Inheritance')?.args.strategy?.[0] ?? ''
      if (!/JOINED|TABLE_PER_CLASS/.test(strategy)) return this.ofEntity(parent)
    }
    const named = entity?.args.name?.[0]
    return { name: snakeCase(named ? stringValue(named).text : cls.name), assumed: true, at }
  }

  /** Spring Data without SQL: a collection of MongoDB, an index of Elasticsearch, keys of Redis. */
  private findStore(cls: ClassInfo): EntityTable | null {
    const at = { file: cls.file, line: cls.line }
    const store = this.annotation(cls, 'Document') ?? this.annotation(cls, 'RedisHash')
    if (!store) return null
    const { collection, indexName, value } = store.args
    const [written] = collection ?? indexName ?? value ?? []
    // MongoDB takes the name of the class.
    return written ? { name: stringValue(written).text, at } : { name: store.name === 'Document' ? cls.name.charAt(0).toLowerCase() + cls.name.slice(1) : cls.fqn, assumed: true, at }
  }

  /** The name JPQL and the default names of collection tables use. */
  entityName(cls: ClassInfo): string {
    const named = this.annotation(cls, 'Entity')?.args.name?.[0]
    return named ? stringValue(named).text : cls.name
  }

  /** The entity a JPQL query means by a name. */
  private entityNamed(name: string): ClassInfo | undefined {
    if (!this.entities) {
      this.entities = new Map()
      for (const cls of this.program.classes) {
        if (this.annotation(cls, 'Entity')) this.entities.set(this.entityName(cls), cls)
      }
    }
    return this.entities.get(lastPart(name))
  }

  // --- queries ---------------------------------------------------------------------------------------------

  /** Undefined when the SQL is, at least in part, put in while the program runs and names no table before that. */
  private read(sql: string): SqlTable[] | undefined {
    const found = distinctTables(tableUses(sql))
    return found.length || !sql.includes('${') ? found : undefined
  }

  ofStatement(s: Statement): SqlTable[] | undefined {
    return this.read(includedSql(s.sql, this.program.fragments))
  }

  /** The SQL in an annotation; undefined for a provider, which puts it together while the program runs. */
  ofAnnotation(a: AnnotationData, from: ClassInfo): SqlTable[] | undefined {
    const parts = a.args.value
    if (a.name.endsWith('Provider') || !parts) return undefined
    return this.read(scriptSql(parts.map((p) => this.program.sqlText(p, from)).join(' ')))
  }

  /** The SQL in an annotation, as it is written; undefined for a provider. */
  textOf(a: AnnotationData, from: ClassInfo): string | undefined {
    return a.name.endsWith('Provider') ? undefined : (a.args.value ?? a.args.query)?.map((p) => this.program.sqlText(p, from)).join(' ')
  }

  private queryOf(decl: MethodInfo | undefined): AnnotationData | undefined {
    return decl && this.program.effectiveAnnotations(decl.annotations, decl.owner).find((a) => a.name === 'Query' || a.name === 'NativeQuery')
  }

  /** What @Query says, and whether that is SQL of the database. */
  queryText(decl: MethodInfo | undefined): { text: string; isNative: boolean; line: number } | undefined {
    const query = this.queryOf(decl)
    const text = decl && query && this.textOf(query, decl.owner)
    return text ? { text, isNative: query.name === 'NativeQuery' || query.args.nativeQuery?.[0] === 'true', line: query.line } : undefined
  }

  /** The query of a repository method; undefined when it has none that says which tables it uses. */
  ofQuery(decl: MethodInfo | undefined, entity: ClassInfo | null | undefined): SqlTable[] | undefined {
    const query = this.queryText(decl)
    if (!query) return undefined
    const text = query.text
      .replace(/#\{\s*#entityName\s*\}/g, entity?.name ?? '?')
      .replace(/[:?]?#\{[^}]*\}/g, ' ? ')
    const found = query.isNative ? distinctTables(tableUses(text)) : this.ofJpql(text)
    return found.length ? found : undefined
  }

  /** The SQL or JPQL given to JdbcTemplate or EntityManager; undefined when no table can be told. */
  ofCall(name: string, sql: string, from: ClassInfo): SqlTable[] | undefined {
    const text = this.program.sqlText(sql, from)
    const found = name === 'createQuery' ? this.ofJpql(text) : distinctTables(tableUses(text))
    return found.length ? found : undefined
  }

  /** JPQL names entities, and what belongs to them: "from Order o join o.lines l". */
  private ofJpql(text: string): SqlTable[] {
    const aliases = new Map<string, ClassInfo>()
    const out: SqlTable[] = []
    for (const { name, op, alias } of tableUses(text)) {
      const [head = '', ...path] = name.split('.')
      const start = aliases.get(head.toLowerCase())
      const cls = start && path.length ? path.reduce<ClassInfo | undefined>((c, part) => c && entityIn(this.program.fieldType(c, part)), start) : this.entityNamed(name)
      if (alias && cls) aliases.set(alias, cls)
      const table = cls && this.ofEntity(cls)
      if (table) out.push({ name: table.name, op })
      else if (!cls && isDynamic(name)) out.push({ name, op })
    }
    return distinctTables(out)
  }
}

/** The class of a field, or of what a collection holds. */
export function entityIn(t: RType | null): ClassInfo | undefined {
  return t?.cls ?? t?.args.at(-1)?.cls ?? undefined
}
