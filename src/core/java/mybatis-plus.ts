// What MyBatis-Plus adds without any source in the project: methods of mappers, services and entities.
import type { ClassInfo, RType } from './program'

/** What a type inherits from MyBatis-Plus. */
export interface Plus {
  kind: 'mapper' | 'service' | 'record'
  /** The class of its table; null when the type does not say. */
  entity: RType | null
  /** The mapper a service works with. */
  mapper?: RType | undefined
}

const LIBRARY = /^com\.(?:baomidou|github\.yulichang)\./
/** Names that nothing else in a Spring project has, so that an import with a wildcard will do. */
const OWN_NAMES = new Set(['BaseMapper', 'MPJBaseMapper', 'IService', 'ServiceImpl', 'MPJBaseService', 'MPJBaseServiceImpl', ...['Lambda', ''].flatMap((n) => [`${n}QueryWrapper`, `${n}UpdateWrapper`]), 'MPJLambdaWrapper'])
const MAPPERS = new Set(['BaseMapper', 'MPJBaseMapper'])
/** Mapper first, entity second. */
const SERVICES_WITH_MAPPER = new Set(['ServiceImpl', 'MPJBaseServiceImpl', 'CrudRepository', 'AbstractRepository'])
const SERVICES = new Set(['IService', 'MPJBaseService', 'IRepository'])
const RECORDS = new Set(['Model', 'AbstractModel'])

/** What every mapper has. A project may declare one of these again, to put an annotation on it. */
const MAPPER_METHODS = new Set([
  'insert', 'insertOrUpdate', 'deleteById', 'deleteByIds', 'deleteBatchIds', 'deleteByMap', 'delete', 'updateById', 'update', 'selectById', 'selectByIds', 'selectBatchIds',
  'selectByMap', 'selectOne', 'selectWithCursor', 'exists', 'selectCount', 'selectList', 'selectMaps', 'selectObjs', 'selectPage', 'selectMapsPage',
])

const OPERATIONS: Record<Plus['kind'], { write: RegExp; read: RegExp }> = {
  mapper: { write: /^(insert|update|delete|upsert|alwaysUpdate|logicDelete)/, read: /^(select|exists)/ },
  service: { write: /^(save|remove|update)(?![a-z])/, read: /^((list|count|page|exists|selectJoin)(?![a-z])|get(By|OptBy|One|Map$|Obj$))/ },
  record: { write: /^(insert|update|delete)/, read: /^select/ },
}
const CHAIN_STARTS = new Set(['query', 'lambdaQuery', 'ktQuery', 'update', 'lambdaUpdate', 'ktUpdate'])
const CHAIN = /^(Lambda|Kt)?(Query|Update)ChainWrapper$/
const CHAIN_ENDS: Record<string, 'read' | 'write'> = { list: 'read', one: 'read', oneOpt: 'read', count: 'read', exists: 'read', page: 'read', update: 'write', remove: 'write' }

const fromLibrary = (t: RType): boolean => !t.cls && !t.typeVar && !t.dims && (t.fqn ? LIBRARY.test(t.fqn) : OWN_NAMES.has(t.base))
const known = (t: RType | undefined): RType | null => (t && !t.typeVar && t.base !== '?' ? t : null)

/** `types` are the library types a type is or extends; `self` is the class itself. */
export function plusOf(types: RType[], self?: RType): Plus | null {
  for (const t of types) {
    if (!fromLibrary(t)) continue
    if (MAPPERS.has(t.base)) return { kind: 'mapper', entity: known(t.args[0]) }
    if (SERVICES_WITH_MAPPER.has(t.base)) return { kind: 'service', entity: known(t.args[1]), mapper: t.args[0] }
    if (SERVICES.has(t.base)) return { kind: 'service', entity: known(t.args[0]) }
    if (RECORDS.has(t.base)) return { kind: 'record', entity: self ?? null }
  }
  return null
}

export const plusOperation = (kind: Plus['kind'], name: string): 'read' | 'write' | undefined => {
  const { write, read } = OPERATIONS[kind]
  return write.test(name) ? 'write' : read.test(name) ? 'read' : undefined
}

/** What a mapper method does that the project declares without any SQL; undefined when MyBatis-Plus has none of the name. */
export const redeclaredOperation = (name: string): 'read' | 'write' | undefined => (MAPPER_METHODS.has(name) ? plusOperation('mapper', name) : undefined)

/** query() and update() without arguments begin a chain; with an entity or a wrapper, update() is the statement itself. */
export const startsChain = (name: string, argc: number): boolean => CHAIN_STARTS.has(name) && (argc === 0 || name.startsWith('lambda') || name.startsWith('kt') || name === 'query')
export const chainType = (name: string): string => (/update/i.test(name) ? 'LambdaUpdateChainWrapper' : 'LambdaQueryChainWrapper')
export const isChain = (t: RType): boolean => !t.cls && CHAIN.test(t.base)
export const chainOperation = (name: string): 'read' | 'write' | undefined => (Object.hasOwn(CHAIN_ENDS, name) ? CHAIN_ENDS[name] : undefined)

export const isPlusType = fromLibrary
/** Conditions such as LambdaQueryWrapper: each method returns the object itself. */
export const isWrapper = (types: RType[]): boolean => types.some((t) => isPlusType(t) && t.base.endsWith('Wrapper'))
export const isPlusClass = (t: RType, name: string): boolean => t.base === name && isPlusType(t)

/** What the reading methods return, by the shape of their names. */
export function plusResult(name: string): 'one' | 'optional' | 'list' | 'page' | null {
  if (/^(selectOne|selectById|getById|getOne|one)$/.test(name)) return 'one'
  if (/^(getOptById|getOneOpt|oneOpt)$/.test(name)) return 'optional'
  if (/^(selectList|selectByIds|selectBatchIds|selectByMap|selectAll|list|listByIds|listByMap)$/.test(name)) return 'list'
  return /^(selectPage|page)$/.test(name) ? 'page' : null
}

/** The table MyBatis-Plus takes for a class without a name for it: an underscore before every capital. */
export const plusTableName = (cls: ClassInfo): string => cls.name.replace(/(?!^)([A-Z])/g, '_$1').toLowerCase()
