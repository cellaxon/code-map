// The library SeaORM: its entities, and the types of what its functions return.
import type { Verb } from './as-sql'
import { isType, type RType, type TypeInfo } from './program'

const QUERIES = /^(?:Select\w*|Paginator|Cursor|Insert\w*|TryInsert|Update(?:One|Many|r)|Delete(?:One|Many|r)|ValidatedDeleteOne)$/

/** What a function of an entity starts. */
export function startOf(name: string): Verb | undefined {
  if (/^(?:find(?:_by_\w+)?|load)$/.test(name) && name !== 'find_by_statement') return 'select'
  if (/^insert(?:_many)?$/.test(name)) return 'insert'
  if (/^update(?:_many)?$/.test(name)) return 'update'
  return /^delete(?:_many|_by_\w+)?$/.test(name) ? 'delete' : undefined
}

export const beside = (item: TypeInfo, name: string): TypeInfo | undefined => {
  const t = item.module.types.get(name)
  return isType(t) ? t : undefined
}

/** The table of an entity, whichever way it is written. */
export function tableOfEntity(item: TypeInfo | undefined): string | undefined {
  if (!item || item.kind === 'external') return undefined
  if (item.data.table) return item.name === 'Entity' ? item.data.table : undefined
  const named = item.impls.find((i) => i.data.trait?.name.endsWith('EntityName'))
  const text = (name: string): string | undefined => {
    const [e] = named?.methods.find((f) => f.name === name)?.data.returns ?? []
    return e?.k === 'text' ? e.text : undefined
  }
  const table = text('table_name')
  return table && [text('schema_name'), table].filter(Boolean).join('.')
}

/** The entity that a type is, or is a row of. */
export function entityOf(t: RType | undefined): TypeInfo | undefined {
  const item = t?.item
  if (!item || item.kind === 'external') return undefined
  const entity = /^(?:Active)?Model(?:Ex)?$/.test(item.name) ? beside(item, 'Entity') : item
  return tableOfEntity(entity) === undefined ? undefined : entity
}

const typed = (item: TypeInfo | undefined): RType | undefined => item && { name: item.name, args: [], item }
const rowOf = (t: RType | undefined): RType | undefined => {
  const entity = entityOf(t)
  return (entity && typed(beside(entity, 'Model'))) ?? t
}

/** Types that SeaORM adds to another one or that are added to it: a change of the row is one of all of them. */
export function relatives(item: TypeInfo): TypeInfo[] {
  if (item.name !== 'Model' || !item.data.derives?.some((d) => /^Derive(?:Entity|Active)?Model$/.test(d))) return []
  return ['Entity', 'ActiveModel'].flatMap((n) => beside(item, n) ?? [])
}

export const isOrmQuery = (t: RType | undefined): boolean => !!t && (!t.item || t.item.kind === 'external') && QUERIES.test(t.name)

export const isAnyEntity = (t: RType | undefined): boolean => !!t && [t, ...(t.also ?? [])].some((x) => x.name === 'EntityTrait' && x.item?.kind !== 'struct')

type Make = (name: string, ...args: (RType | undefined)[]) => RType

/** order::Entity::find(), Row::find_by_statement(...) */
export function ormStart(of: RType, name: string, make: Make): RType | undefined {
  if (name === 'find_by_statement') return make('Selector', of)
  // It has a function "to", as entities do.
  if (/^(?:belongs_to|has_many|has_one)$/.test(name) && entityOf(of)) return make('RelationBuilder')
  // fn all<E: EntityTrait>() { E::find() }: a query, of whatever entity.
  const verb = (entityOf(of) || isAnyEntity(of)) && startOf(name)
  if (!verb) return undefined
  return make(verb === 'select' ? 'Select' : verb === 'insert' ? 'Insert' : `${verb === 'update' ? 'Update' : 'Delete'}${name.endsWith('many') ? 'Many' : 'One'}`, of)
}

/** What a function of a row returns: order.find_related(customer::Entity), order.update(db). */
export function ormOfRow(on: RType, name: string, args: (RType | undefined)[], make: Make): RType | undefined {
  const entity = entityOf(on)
  if (!entity || on.item === entity) return undefined
  const [row, active] = [typed(beside(entity, 'Model')), typed(beside(entity, 'ActiveModel'))]
  if (name === 'find_related') return make('Select', args[0])
  if (name === 'find_linked') return make('Select', make('Value'))
  if (name === 'into_active_model' || name === 'reset_all') return active
  if (name === 'insert' || name === 'update' || name === 'try_into_model') return make('Result', row)
  return name === 'save' ? make('Result', active) : name === 'delete' ? make('Result', make('DeleteResult')) : undefined
}

/** What a function of a query returns. */
export function ormResult(on: RType, { name, types, args }: { name: string; types: (RType | undefined)[]; args: (RType | undefined)[] }, make: Make): RType {
  const [first, second] = on.args
  const isMany = on.name === 'SelectTwoMany'
  const [row, other] = [rowOf(first), rowOf(second)]
  const one = second ? make('()', row, isMany ? make('Vec', other) : make('Option', other)) : row
  if (name === 'one') return make('Result', make('Option', one))
  if (name === 'all' || name === 'fetch' || name === 'fetch_page' || name === 'exec_with_returning_many') return make('Result', make('Vec', one))
  if (name === 'stream') return make('Result', make('Vec', make('Result', one)))
  if (name === 'count' || name === 'num_items' || name === 'num_pages' || name === 'exec_without_returning') return make('Result', make('u64'))
  if (name === 'exec_with_returning') return make('Result', on.name.endsWith('Many') ? make('Vec', row) : row)
  if (name === 'exec') return make('Result', on.name === 'UpdateOne' ? row : make('ExecResult'))
  if (name === 'paginate') return { ...on, name: 'Paginator' }
  if (name === 'into_query') return make('SelectStatement')
  if (/^into_(?:model|partial_model|tuple|values|json)$/.test(name)) return make('Selector', types[0] ?? make('Value'))
  if (/^find_(?:also|both)_related$/.test(name)) return make('SelectTwo', first, args[0])
  if (name === 'find_with_related') return make('SelectTwoMany', first, args[0])
  if (/^find_\w+_linked$/.test(name)) return make(name === 'find_with_linked' ? 'SelectTwoMany' : 'SelectTwo', first, make('Value'))
  return on
}
