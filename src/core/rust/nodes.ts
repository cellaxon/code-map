// Reads the small parts of a syntax tree: paths, types, bounds and names that are brought in.
import type { Node } from 'web-tree-sitter'
import { isComment, kids as allKids } from '../syntax'
import type { ItemData, TypeData } from './model'

/** Without a prototype: looking up a name such as "constructor" must not find anything of Object. */
export const nameTable = <T = string>(): Record<string, T> => Object.create(null) as Record<string, T>
export const kids = (n: Node | null): Node[] => (n ? allKids(n).filter((c) => !isComment(c)) : [])
export const field = (n: Node | null, name: string): Node | null => n?.childForFieldName(name) ?? null

/** Says nothing about what can be called. */
const MARKERS = new Set(['Send', 'Sync', 'Unpin', 'Sized', 'Copy', 'Clone', 'Debug'])
export const ITEMS: Record<string, ItemData['kind']> = {
  struct_item: 'struct',
  union_item: 'struct',
  enum_item: 'enum',
  trait_item: 'trait',
  type_item: 'type',
  const_item: 'const',
  static_item: 'const',
}
export const isItem = (n: Node): boolean => n.type in ITEMS || n.type === 'function_item' || n.type === 'impl_item' || n.type === 'use_declaration' || n.type === 'mod_item'

/** Path without type arguments: `<Vec<T> as Trait>::new` is "Vec::new". */
export function pathOf(n: Node | null): string {
  if (!n) return ''
  switch (n.type) {
    case 'scoped_identifier':
    case 'scoped_type_identifier': {
      const path = pathOf(field(n, 'path'))
      return `${path && `${path}::`}${field(n, 'name')?.text ?? ''}`
    }
    case 'generic_type':
    case 'generic_type_with_turbofish':
    case 'reference_type':
    case 'qualified_type':
      return pathOf(field(n, 'type'))
    case 'generic_function':
      return pathOf(field(n, 'function'))
    case 'dynamic_type':
    case 'abstract_type':
      return pathOf(field(n, 'trait'))
    case 'bracketed_type':
      return pathOf(kids(n)[0] ?? null)
    default:
      return n.text.replace(/\s+/g, '')
  }
}

/** `rename` finds out what a name means that is declared in a function. */
export function typeOf(n: Node | null, rename: (path: string) => string = (p) => p): TypeData | undefined {
  const inside = (list: Node[]): TypeData[] => list.flatMap((k) => (k.type === 'lifetime' ? [] : (typeOf(k, rename) ?? { name: '_' })))
  switch (n?.type) {
    case undefined:
    case 'lifetime':
      return undefined
    case 'reference_type':
    case 'pointer_type':
      return typeOf(field(n, 'type'), rename)
    case 'dynamic_type':
    case 'abstract_type': {
      const t = typeOf(field(n, 'trait'), rename)
      return t && { ...t, dyn: true }
    }
    case 'bounded_type': {
      const all = kids(n).flatMap((k) => typeOf(k, rename) ?? [])
      const first = all.find((t) => !MARKERS.has(t.name)) ?? all[0]
      return first && { ...first, ...(all.some((t) => t.dyn) ? { dyn: true } : {}) }
    }
    case 'generic_type': {
      const args = inside(kids(field(n, 'type_arguments')))
      return { name: rename(pathOf(field(n, 'type'))), ...(args.length ? { args } : {}) }
    }
    case 'type_binding':
      return typeOf(field(n, 'type'), rename)
    case 'tuple_type':
      return { name: '()', args: inside(kids(n)) }
    case 'unit_type':
      return { name: '()' }
    case 'array_type':
      return { name: '[]', args: inside([field(n, 'element')].filter((x) => x !== null)) }
    case 'function_type': {
      const takes = inside(kids(field(n, 'parameters')))
      return { name: 'fn', args: [typeOf(field(n, 'return_type'), rename) ?? { name: '()' }, ...takes] }
    }
    default: {
      const name = pathOf(n)
      return name === '_' ? undefined : { name: rename(name) }
    }
  }
}

/** Calls `add` for every name that a use declaration brings in. */
export function readUse(n: Node | null, prefix: string, add: (alias: string, path: string) => void, globs: string[]): void {
  if (!n) return
  const full = (path: string): string => (prefix && path ? `${prefix}::${path}` : prefix || path)
  if (n.type === 'use_list') for (const k of kids(n)) readUse(k, prefix, add, globs)
  else if (n.type === 'scoped_use_list') readUse(field(n, 'list'), full(pathOf(field(n, 'path'))), add, globs)
  else if (n.type === 'use_wildcard') globs.push(full(pathOf(kids(n)[0] ?? null)))
  else {
    const isAlias = n.type === 'use_as_clause'
    const path = pathOf(isAlias ? field(n, 'path') : n)
    // use a::{self}
    const whole = path === 'self' && prefix ? prefix : full(path)
    const alias = isAlias ? field(n, 'alias')?.text : whole.split('::').at(-1)
    if (alias && alias !== '_') add(alias, whole)
  }
}

export const boundsOf = (n: Node | null, rename?: (path: string) => string): TypeData[] => kids(n).flatMap((k) => typeOf(k, rename) ?? []).filter((t) => !MARKERS.has(t.name))

/** What is demanded of type parameters, beside them and after "where". */
export function allBounds(n: Node, rename?: (path: string) => string): Record<string, TypeData[]> | undefined {
  const out = nameTable<TypeData[]>()
  const add = (name: string, bounds: TypeData[]): void => {
    out[name] = [...(out[name] ?? []), ...bounds]
  }
  for (const p of kids(field(n, 'type_parameters'))) if (p.type === 'type_parameter') add(field(p, 'name')?.text ?? '', boundsOf(field(p, 'bounds'), rename))
  for (const w of kids(n).filter((k) => k.type === 'where_clause').flatMap(kids)) if (w.type === 'where_predicate') add(pathOf(field(w, 'left')), boundsOf(field(w, 'bounds'), rename))
  return Object.keys(out).length ? out : undefined
}
