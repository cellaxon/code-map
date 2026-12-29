// What is known about the standard library and a few others: as much as it takes to follow a value of the project
// through them.
import { isDieselQuery } from './diesel'
import { ownItem, type RType } from './program'
import { isOrmQuery, ormResult } from './sea-orm-types'
import { isSeaQuery } from './sea-query'
import { ROUTERS } from './verbs'

/** Something of a library that is of no further interest. Its methods lead nowhere and hand out more of the same. */
export const LIBRARY: RType = { name: '?', args: [] }
export const make = (name: string, ...args: (RType | undefined)[]): RType => ({ name, args })
const TEXT = make('String')
const NUMBER = make('i32')
const BOOL = make('bool')
const some = (t: RType | undefined): RType => make('Option', t)
const many = (t: RType | undefined): RType => make('Vec', t)

const LISTS = new Set('[] Vec VecDeque HashSet BTreeSet IndexSet BinaryHeap LinkedList Iterator IntoIterator DoubleEndedIterator ExactSizeIterator Stream BoxStream SmallVec Receiver UnboundedReceiver Iter IntoIter'.split(' '))
const MAPS = new Set(['HashMap', 'BTreeMap', 'IndexMap', 'DashMap', 'FxHashMap'])
const LOCKS = new Set(['Mutex', 'RwLock'])
const isMaybe = (t: RType): boolean => t.name === 'Option' || t.name === 'Result'

/** What one of several is, or what an option holds. */
export function elementOf(t: RType | undefined): RType | undefined {
  if (!t) return undefined
  if (LISTS.has(t.name) || isMaybe(t)) return t.args[0]
  if (MAPS.has(t.name)) return { name: '()', args: t.args.slice(0, 2) }
  return ownItem(t) ? (t.guess ? t : undefined) : t === LIBRARY ? t : t.args.length === 1 ? t.args[0] : LIBRARY
}

/** What is left after "?", or after unwrap. */
export const unwrapped = (t: RType | undefined): RType | undefined => (t && isMaybe(t) ? t.args[0] : t)
/** It holds something, and lets others use it as if it were that. */
export const isWrapper = (t: RType): boolean => t.args.length === 1 && !LISTS.has(t.name) && !isMaybe(t) && !/^\W/.test(t.name) && !/^(?:fn|SqlQuery|DieselQuery|Selection|SqlBuilder)$/.test(t.name) && !isOrmQuery(t)

/** What a method of a library gives to the closure that it is called with. */
export function givenBy(on: RType, name: string, at: number, start: () => RType | undefined): RType | undefined {
  if (on === LIBRARY) return on
  if (isMaybe(on) && /^(?:map_err|or_else|unwrap_or_else|inspect_err|with_context|ok_or_else)$/.test(name)) return on.args[1]
  if (/^(?:try_)?fold$|^scan$/.test(name) && !at) return start()
  if (MAPS.has(on.name) && name === 'retain') return on.args[at]
  const one = LOCKS.has(on.name) || on.name === 'Entry' ? on.args[0] : elementOf(on)
  return /_ok$|^try_|^and_then$/.test(name) && !isMaybe(on) ? unwrapped(one) : one
}

/** What a tuple struct of a library holds, such as Some(x) or Json(x). */
export function partOf(t: RType | undefined, pattern: string): RType | undefined {
  if (!t) return undefined
  if (pattern === 'Some' || pattern === 'Ok') return unwrapped(t)
  if (pattern === 'Err') return t.name === 'Result' ? t.args[1] : undefined
  return ownItem(t) ? undefined : t.name === pattern ? t.args[0] : t
}

const SAME = /^(?:clone|cloned|copied|as_ref|as_mut|as_deref|as_deref_mut|borrow|borrow_mut|to_owned|by_ref|deref|deref_mut|inspect|inspect_err|await|boxed|boxed_local|into_future|instrument|pin|fuse|as_slice|to_vec|into_boxed_slice|unwrap_or_clone|or|or_else|xor|into_inner|load|load_full)$/
const SAME_LIST = /^(?:iter|iter_mut|into_iter|into_par_iter|par_iter|drain|filter|rev|skip|skip_while|take|take_while|chain|peekable|step_by|cycle|sorted\w*|unique\w*|dedup\w*|split_off|buffered|buffer_unordered|as_slice|stream|partition)$/
const ONE = /^(?:next|next_back|first|first_mut|last|last_mut|get|get_mut|pop|pop_front|pop_back|front|back|front_mut|back_mut|find|nth|min|max|min_by\w*|max_by\w*|reduce|peek|peek_mut|recv|try_next)$/
const TO_TEXT = /^(?:to_string|to_lowercase|to_uppercase|to_ascii_\w+|trim\w*|replace|replacen|repeat|join|concat|as_str|as_mut_str|into_string|to_string_lossy)$/

/** They hand out the text that a builder of the crate sql_builder has put together. */
export const BUILT = /^(?:sql|query|query_values|subquery|subquery_as)$/

export interface MethodUse {
  name: string
  /** Type arguments that are written in the call. */
  types: (RType | undefined)[]
  args: (RType | undefined)[]
}

/** The rows that a query gives for what is selected. */
const selected = (t: RType | undefined): RType | undefined => (t?.name === 'Selection' ? t.args[0] : t?.name === '()' ? { ...t, args: t.args.map((a) => selected(a) ?? LIBRARY) } : undefined)

/** What a method of a library returns; nothing when it depends on something that is not known. */
export function resultOf(on: RType, { name, types, args }: MethodUse): RType | undefined {
  const [held, second] = on.args
  const closure = args.find((a) => a?.name === 'fn')?.args[0]
  if (isMaybe(on)) {
    if (/^(?:unwrap|expect|unwrap_or|unwrap_or_else|unwrap_or_default|unwrap_unchecked|insert|get_or_insert\w*)$/.test(name)) return held
    if (name === 'ok') return some(held)
    if (name === 'err') return some(second)
    if (name === 'unwrap_err' || name === 'expect_err') return second
    if (name === 'ok_or' || name === 'ok_or_else') return make('Result', held)
    if (name === 'map' || name === 'zip') return { ...on, args: [name === 'zip' ? make('()', held, unwrapped(args[0])) : closure, second] }
    if (name === 'map_err') return { ...on, args: [held, closure] }
    if (name === 'and_then' || name === 'then') return closure
    if (name === 'map_or' || name === 'map_or_else') return args[0]?.name === 'fn' ? closure : (args[0] ?? closure)
    // What Diesel adds: nothing found is no error.
    if (name === 'optional' && !args.length) return { ...on, args: [some(held), second] }
    if (name === 'flatten' || name === 'transpose') return name === 'flatten' ? held : held && isMaybe(held) ? { ...held, args: [make(on.name, held.args[0]), ...held.args.slice(1)] } : on
    if (name.startsWith('is_')) return BOOL
    if (/^(?:iter|into_iter|iter_mut)$/.test(name)) return many(held)
    // Also what anyhow, tracing and the like add to a result.
    return on
  }
  if (MAPS.has(on.name)) {
    if (/^(?:get|get_mut|remove|insert)$/.test(name)) return some(second)
    if (/^(?:values|into_values|values_mut)$/.test(name)) return many(second)
    if (/^(?:keys|into_keys)$/.test(name)) return many(held)
    if (/^(?:iter|iter_mut|into_iter|drain)$/.test(name)) return many({ name: '()', args: [held, second] })
    if (name === 'entry') return make('Entry', second)
    if (SAME.test(name)) return on
    return name === 'len' ? NUMBER : LIBRARY
  }
  if (on.name === 'Entry') return /^(?:or_insert\w*|or_default)$/.test(name) ? held : /^and_modify$/.test(name) ? on : LIBRARY
  if (LISTS.has(on.name)) {
    // orders.load_one(customer::Entity, db), of SeaORM
    if (name.startsWith('load_') && args[0]) {
      const row = ormResult(make('Select', args[0]), { name: 'one', types, args }, make).args[0]
      return make('Result', many(name === 'load_one' ? row : many(row?.args[0])))
    }
    if (name === 'collect' || name === 'try_collect') {
      const to = types[0]
      if (name === 'try_collect') return make('Result', to ?? many(unwrapped(held)))
      // collect::<Vec<_>>()
      return to ? (to.args[0] ? to : { ...to, args: [held, ...to.args.slice(1)] }) : many(held)
    }
    if (SAME_LIST.test(name) || SAME.test(name)) return on.name === '[]' ? many(held) : on
    if (ONE.test(name)) return some(held)
    if (name === 'map' || name === 'then') return many(closure)
    if (name === 'map_ok' || name === 'and_then') return many(name === 'map_ok' ? make('Result', closure) : closure)
    if (name === 'filter_map' || name === 'flat_map') return many(elementOf(closure))
    if (name === 'flatten') return many(elementOf(held))
    if (name === 'enumerate') return many(make('()', NUMBER, held))
    if (name === 'zip') return many(make('()', held, elementOf(args[0])))
    if (name === 'fold' || name === 'try_fold') return args[0]
    if (/^(?:windows|chunks\w*)$/.test(name)) return many(many(held))
    if (name === 'remove' || name === 'swap_remove') return held
    if (/^(?:any|all|contains|is_empty|starts_with|ends_with)$/.test(name)) return BOOL
    if (/^(?:len|count|position|sum|product|capacity)$/.test(name)) return NUMBER
    return TO_TEXT.test(name) ? TEXT : LIBRARY
  }
  if (LOCKS.has(on.name) && /^(?:lock|read|write|lock_owned|read_owned|write_owned|get_mut|try_lock|try_read|try_write|into_inner)$/.test(name)) return held
  if (on.name === 'QueryBuilder') return name === 'build' ? make('SqlQuery', LIBRARY) : name.startsWith('build_query') ? make('SqlQuery', types.at(-1)) : on
  if (on.name === 'SqlBuilder' && !on.item) return BUILT.test(name) ? make('Result', TEXT) : on
  if (isDieselQuery(on)) {
    const row = types.at(-1) ?? (on.name === 'DieselQuery' ? held : undefined) ?? LIBRARY
    if (name === 'first' || name === 'get_result') return make('Result', row)
    if (name === 'load' || name === 'get_results' || name === 'load_iter') return make('Result', many(row))
    if (name === 'load_stream') return make('Result', many(make('Result', row)))
    if (name === 'execute') return make('Result', NUMBER)
    // select(Order::as_select())
    if (name === 'select' || name === 'returning') return make('DieselQuery', selected(args[0]))
    return on.name === 'DieselQuery' ? on : make('DieselQuery')
  }
  if (isOrmQuery(on)) return ormResult(on, { name, types, args }, make)
  if (isSeaQuery(on)) return name === 'to_string' ? TEXT : name.startsWith('build') ? make('()', TEXT, LIBRARY) : name === 'query' ? make('WithQuery') : on
  if (ROUTERS.has(on.name)) return name === 'split_for_parts' ? make('()', make('Router'), LIBRARY) : on
  if (on.name === 'SqlQuery') {
    if (name === 'fetch_one') return make('Result', held)
    if (name === 'fetch_optional') return make('Result', some(held))
    if (name === 'fetch_all') return make('Result', many(held))
    if (name === 'fetch') return many(make('Result', held))
    if (name === 'map' || name === 'try_map') return { ...on, args: [name === 'map' ? closure : unwrapped(closure)] }
    if (name === 'execute' || name === 'execute_many') return make('Result', LIBRARY)
    return on
  }
  if (name === 'parse') return make('Result', types[0] ?? LIBRARY)
  if (TO_TEXT.test(name)) return TEXT
  if (SAME.test(name)) return on
  // cache.get::<Settings>()
  return types.find((t) => t?.item) ?? LIBRARY
}

/** What a function of a library returns, by its path. */
export function returnOf(path: string, args: (RType | undefined)[], types: (RType | undefined)[]): RType | undefined {
  const parts = path.split('::')
  const name = parts.at(-1) ?? ''
  const of = parts.at(-2) ?? ''
  const [first] = args
  if (/^diesel::|^(?:insert_into|insert_or_ignore_into|replace_into|sql_query)$/.test(path) && /^(?:update|delete|insert_into|insert_or_ignore_into|replace_into|select|sql_query)$/.test(name)) return make('DieselQuery')
  // sea_query::Query::select()
  if (of === 'Query' && /^(?:select|insert|update|delete|with)$/.test(name)) return make(name === 'with' ? 'WithClause' : `${name[0]?.toUpperCase()}${name.slice(1)}Statement`)
  // sea_orm::Insert::one(order)
  if (/(?:^|::)(?:Insert|Update|Delete)::(?:one|many)$/.test(path)) return make(of === 'Insert' ? of : `${of}${name === 'one' ? 'One' : 'Many'}`, first)
  if (of === 'Table' && name === 'truncate') return make('TableTruncateStatement')
  if (name === 'find_by_statement') return make('Selector', LIBRARY)
  if (of === 'Statement' && name.startsWith('from_')) return make('Statement')
  if (name === 'Some') return some(first)
  if (name === 'Ok') return make('Result', first)
  if (name === 'Err') return make('Result', undefined, first)
  // Something built from its parts: Json(x), State(x).
  if (/^[A-Z]/.test(name)) return make(name, ...args)
  if (/^(?:Arc|Box|Rc|Cow|Mutex|RwLock|Pin|OnceCell|OnceLock|LazyLock|Lazy|ArcSwap|Extension)$/.test(of) && /^(?:new|pin|from|from_pointee|new_cyclic|clone)$/.test(name)) return name === 'clone' ? first : make(of, first?.name === 'fn' && /Lock|Lazy/.test(of) ? first.args[0] : first)
  if (of === 'String' || of === 'str') return TEXT
  if (/^(?:take|replace|clone|black_box|identity|from_ref)$/.test(name)) return first
  if (/^(?:from|into|try_from|default|deref|as_ref)$/.test(name) && /^(?:Default|From|Into|TryFrom|TryInto|)$/.test(of)) return undefined
  if (name === 'spawn' || name === 'timeout' || name === 'spawn_blocking') {
    const run = name === 'timeout' ? args[1] : first
    return make('Result', run?.name === 'fn' ? run.args[0] : run)
  }
  if (name === 'block_on' || name === 'block_in_place') return first?.name === 'fn' ? first.args[0] : first
  if (name === 'join_all') return many(elementOf(first))
  if (name === 'try_join_all') return make('Result', many(unwrapped(elementOf(first))))
  if (/^[A-Z]/.test(of)) return make(of, ...(/^(?:new|with_\w+|default|builder|from\w*|open|connect\w*|init)$/.test(name) ? [] : [LIBRARY]))
  return types.find((t) => t?.item) ?? LIBRARY
}
