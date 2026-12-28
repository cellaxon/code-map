// Which APIs a change of the code touches: compares two versions of the changed files declaration by
// declaration, so that comments, formatting and code that only moved do not count, and follows what is left.
import type { Analysis } from './analyze'
import { findEndpoints, type Handler } from './java/endpoints'
import { extractFile, parseJava } from './java/extract-java'
import { mapperParts } from './java/extract-mapper'
import { changesSince } from './git'
import type { MapperElement, JavaFileData } from './java/model'
import { outline, type JavaPart } from './java/outline'
import { Program, selfType, type ClassInfo, type MethodInfo } from './java/program'
import { isAnalysedPath, loadSource } from './source-files'
import { createJavaParser } from './java/syntax'
import { findTriggers } from './java/triggers'
import type { AffectedApi, ChangedCode, EndpointRef, Impact } from './types'

type Change = ChangedCode['change']
interface Located {
  file: string
  line: number
  text: string
}
type JavaCode = JavaPart & Located
type MapperCode = Omit<MapperElement, 'uses'> & Located
interface Difference<T> {
  change: Change
  /** The current version, or the last one of what is gone. */
  part: T
}
/** A change, the nodes that stand for it on the map, and methods that it affects without a call. */
type Item = Omit<ChangedCode, 'apis'> & { nodes: string[]; near: string[] }

const YIELD_EVERY_MS = 30

export async function impactOf(a: Analysis, base: string): Promise<Impact> {
  const { bases, files, before } = await changesSince(a.root, base)
  const analysed = files.filter(isAnalysedPath)
  const former = await before(analysed)
  const old = { java: [] as JavaCode[], mapper: [] as MapperCode[], units: [] as JavaFileData[] }
  const now = { java: [] as JavaCode[], mapper: [] as MapperCode[] }
  const others = files.filter((f) => !isAnalysedPath(f) && !f.startsWith('.codemap/'))
  const parser = await createJavaParser(a.wasmDir)
  try {
    let rested = performance.now()
    for (const file of analysed) {
      const at = <T extends object>(parts: T[]): (T & { file: string })[] => parts.map((p) => ({ ...p, file }))
      const was = former.get(file)
      const is = await loadSource(a.root, file).then((s) => s.text, () => undefined)
      if (file.endsWith('.java')) {
        if (is !== undefined) now.java.push(...at(parseJava(parser, is, outline)))
        if (was === undefined) continue
        parseJava(parser, was, (root) => {
          old.java.push(...at(outline(root)))
          old.units.push(extractFile(root, file))
        })
      } else {
        const [then, today] = [at(mapperParts(was ?? '')), at(mapperParts(is ?? ''))]
        if (!then.length && !today.length) others.push(file)
        old.mapper.push(...then)
        now.mapper.push(...today)
      }
      if (performance.now() - rested > YIELD_EVERY_MS) {
        await new Promise((done) => setImmediate(done))
        rested = performance.now()
      }
    }
  } finally {
    parser.delete()
  }

  const changed = new Set(analysed)
  const units = [...new Set(a.program.classes.map((c) => c.unit))].filter((u) => !changed.has(u.file))
  const then = new Program([...units, ...old.units], [])
  const java = differences(old.java, now.java, (p) => `${p.kind} ${p.cls}#${p.name}`)
  const current = java.length ? handlersOf(a.program) : []
  const items = [...javaItems(a, then, java, now.java, current), ...mapperItems(a, differences(old.mapper, now.mapper, (p) => p.key))].sort((x, y) => (x.file < y.file ? -1 : Number(x.file > y.file)))
  const handlers = compareHandlers(java.length ? handlersOf(then) : [], current)
  const { reached, marks } = a.graph.impact(items)

  const apis: AffectedApi[] = a.summary.endpoints.flatMap((e) => {
    const hit = reached.get(e.id)
    const was = handlers.moved.get(e.id)
    const state = handlers.added.has(e.id) ? 'added' : was ? 'moved' : undefined
    if (!hit && !state) return []
    return [{ id: e.id, http: e.http, path: e.path, writes: e.writes, by: hit?.by ?? [], ...(state ? { state } : {}), ...(was ? { was } : {}), ...(hit?.uncertain ? { uncertain: true } : {}), ...(hit?.node ? { node: hit.node } : {}) }]
  })
  const rank = (x: AffectedApi): number => (x.state === 'added' ? 0 : x.state === 'moved' ? 1 : x.uncertain ? 3 : 2)
  const counts = items.map(() => 0)
  for (const { by } of apis) for (const i of by) counts[i] = (counts[i] ?? 0) + 1
  return {
    base,
    bases,
    apis: apis.sort((x, y) => rank(x) - rank(y)),
    removed: handlers.removed,
    code: items.map(({ nodes: _, near: __, ...item }, i) => ({ ...item, apis: counts[i] ?? 0 })),
    others: others.sort(),
    marks,
  }
}

/** Pairs up two versions by key. When several share one, those in the same file belong together. */
function differences<T extends Located>(old: T[], now: T[], keyOf: (part: T) => string): Difference<T>[] {
  const left = new Map<string, T[]>()
  for (const p of old) left.set(keyOf(p), [...(left.get(keyOf(p)) ?? []), p])
  const take = (p: T, sameFile: boolean): T | undefined => {
    const list = left.get(keyOf(p)) ?? []
    const at = sameFile ? list.findIndex((o) => o.file === p.file) : 0
    return at < 0 ? undefined : list.splice(at, 1)[0]
  }
  const pairs = now.map((part) => ({ part, was: take(part, true) }))
  const out: Difference<T>[] = []
  for (const { part, was = take(part, false) } of pairs) {
    if (!was) out.push({ change: 'added', part })
    else if (was.text !== part.text) out.push({ change: 'changed', part })
  }
  for (const rest of left.values()) for (const part of rest) out.push({ change: 'removed', part })
  return out
}

// --- Java ------------------------------------------------------------------------------------------------

/** What makes up a data type besides its fields: constructors, getters and setters. */
const SHAPING = /^(?:<init>\(|(?:get|is)[A-Z]\w*\(\)|set[A-Z]\w*\([^,()]+\))/
/** Methods with these annotations run before every handler of their controller. */
const BEFORE_HANDLERS = new Set(['InitBinder', 'ModelAttribute'])

/** One item for each changed method, and one for all else that has changed in a class. A class that is new or gone is one item. */
function javaItems(a: Analysis, then: Program, found: Difference<JavaCode>[], now: JavaCode[], handlers: Handler[]): Item[] {
  const { program } = a
  const classes = new Map(program.classes.map((c) => [`${c.file} ${c.fqn}`, c]))
  const types = new Types(a)
  const whole = new Map(found.filter((d) => d.part.kind === 'class' && d.change !== 'changed').map((d) => [`${d.part.file} ${d.part.cls}`, d]))
  /** The class or one around it that is new or gone. */
  const wholeOf = (p: JavaCode, change: Change): Difference<JavaCode> | undefined => {
    for (let name = p.cls; name; name = name.slice(0, Math.max(0, name.lastIndexOf('.')))) {
      const d = whole.get(`${p.file} ${name}`)
      if (d?.change === change) return d
    }
    return undefined
  }
  const roleOf = (cls: ClassInfo | undefined, p: Program): ChangedCode['kind'] => (!cls ? 'class' : p === program && types.isDto(cls) ? 'dto' : p.role(cls))
  const items = new Map<string, Item & { details: Set<string> }>()
  for (const { change, part } of found) {
    const { file, line } = part
    const cls = classes.get(`${file} ${part.cls}`)
    const top = wholeOf(part, change)
    const method = !top && part.kind === 'method'
    const owner = top?.part ?? part
    const key = `${file} ${owner.cls} ${method ? part.name : ''}`
    const simple = owner.cls.slice(owner.cls.lastIndexOf('.') + 1)
    let item = items.get(key)
    if (!item) {
      const name = part.name.slice(0, part.name.indexOf('('))
      const current = classes.get(`${file} ${owner.cls}`)
      const kind = current ? roleOf(current, program) : roleOf(then.classById.get(owner.cls), then)
      items.set(key, (item = { id: '', change: top || method ? change : 'changed', kind, label: method ? `${simple}.${name === '<init>' ? 'new' : name}` : simple, file, line: top?.part.line ?? line, nodes: [], near: [], details: new Set() }))
    }
    if (part.kind === 'field' && !top) item.details.add(part.name)
    if (!cls) continue
    const own = cls.methods.find((m) => m.id.slice(cls.id.length + 1) === part.name)
    const nodes: string[] = []
    const reshape = (): void => {
      const touched = types.around(cls)
      nodes.push(...touched.map((c) => types.node(c)))
      item.near.push(...types.handling(touched))
    }
    if (part.kind === 'method') {
      if (own) nodes.push(...methodNodes(program, own))
      if (SHAPING.test(part.name)) reshape()
      if (own?.annotations.some((x) => BEFORE_HANDLERS.has(x.name))) item.near.push(...handlers.filter((h) => program.lineage(selfType(h.controller)).some((t) => t.cls === cls)).map((h) => `m:${h.method.id}`))
    } else {
      reshape()
      const methods = part.kind === 'class' ? (top ? [] : cls.methods) : top ? [] : users(cls, part.name, now, classes)
      nodes.push(...methods.flatMap((m) => methodNodes(program, m)))
    }
    item.nodes.push(...nodes)
  }
  return [...items.values()].map(({ details, nodes, near, ...item }) => {
    const known = [...new Set(nodes)]
    const id = known.find((n) => a.graph.has(n))
    return { ...item, id: id && /^(?:m|dto|entity):/.test(id) && !(details.size && id.startsWith('m:')) ? id : '', ...(details.size ? { detail: [...details].join(', ') } : {}), nodes: known, near: [...new Set(near)] }
  })
}

/** A method without a body stands for those that implement it. */
function methodNodes(program: Program, m: MethodInfo): string[] {
  const role = program.role(m.owner)
  if (m.hasBody || role === 'mapper' || role === 'repository') return [`m:${m.id}`]
  return program.implementersOf(m.owner).flatMap((c) => c.methods.filter((x) => x.name === m.name && x.params.length === m.params.length)).map((x) => `m:${x.id}`)
}

/** Methods of a class, and of those around and inside it, that name a field. */
function users(cls: ClassInfo, field: string, now: JavaCode[], classes: Map<string, ClassInfo>): MethodInfo[] {
  const within = (x: string): boolean => x === cls.fqn || x.startsWith(`${cls.fqn}.`) || cls.fqn.startsWith(`${x}.`)
  return now
    .filter((p) => p.kind === 'method' && p.file === cls.file && within(p.cls) && ` ${p.text} `.includes(` ${field} `))
    .flatMap((p) => {
      const owner = classes.get(`${p.file} ${p.cls}`)
      return owner?.methods.find((m) => m.id.slice(owner.id.length + 1) === p.name) ?? []
    })
}

/** Data types: a change of one shows in every type that extends it or has it as a field. */
class Types {
  private holders?: Map<ClassInfo, Set<ClassInfo>>
  private locals?: Map<string, Set<MethodInfo>>

  constructor(private readonly a: Analysis) {}

  isDto(cls: ClassInfo): boolean {
    return this.a.graph.has(`dto:${cls.id}`)
  }

  /** The type itself and all in which its change shows; nothing for what is not data. */
  around(cls: ClassInfo): ClassInfo[] {
    const { program } = this.a
    const isData = (c: ClassInfo): boolean => ['class', 'entity'].includes(program.role(c))
    if (!isData(cls)) return []
    const seen = new Set([cls])
    for (const c of seen) {
      for (const sub of program.implementersOf(c)) if (isData(sub)) seen.add(sub)
      for (const holder of this.holdersOf(c)) seen.add(holder)
    }
    return [...seen]
  }

  node(cls: ClassInfo): string {
    return `${this.a.program.role(cls) === 'entity' ? 'entity' : 'dto'}:${cls.id}`
  }

  /** Methods with a variable of one of the types: what they return may hold it without saying so. */
  handling(types: ClassInfo[]): string[] {
    const { program } = this.a
    if (!this.locals) {
      this.locals = new Map()
      for (const m of program.classes.flatMap((c) => c.methods)) {
        for (const { type } of m.locals.slice(m.params.length)) for (const name of type.match(/[\w$]+/g) ?? []) this.locals.set(name, (this.locals.get(name) ?? new Set()).add(m))
      }
    }
    const wanted = new Set(types)
    const names = (t: ReturnType<Program['resolveType']>): boolean => (!!t.cls && wanted.has(t.cls)) || t.args.some(names)
    const candidates = new Set(types.flatMap((c) => [...(this.locals?.get(c.name) ?? [])]))
    return [...candidates].filter((m) => m.locals.slice(m.params.length).some((l) => l.type && names(program.resolveType(l.type, m.owner, m)))).map((m) => `m:${m.id}`)
  }

  /** Entities refer to each other in circles, and saving one does not change the others: only plain types count. */
  private holdersOf(cls: ClassInfo): Iterable<ClassInfo> {
    if (!this.holders) {
      this.holders = new Map()
      const { program } = this.a
      for (const c of program.classes) {
        if (program.role(c) !== 'class') continue
        const add = (t: ReturnType<Program['resolveType']>): void => {
          if (t.cls && t.cls !== c) this.holders?.set(t.cls, (this.holders.get(t.cls) ?? new Set()).add(c))
          t.args.forEach(add)
        }
        for (const type of new Set(Object.values(c.fields))) add(program.resolveType(type, c))
      }
    }
    return this.holders.get(cls) ?? []
  }
}

// --- mapper files ------------------------------------------------------------------------------------------

function mapperItems(a: Analysis, found: Difference<MapperCode>[]): Item[] {
  if (!found.length) return []
  const usedBy = new Map<string, string[]>()
  for (const { elements } of a.program.mappers) for (const e of elements) for (const u of e.uses) usedBy.set(u, [...(usedBy.get(u) ?? []), e.key])
  const node = (key: string): string[] => {
    const id = key.slice(key.indexOf(':') + 1)
    const dot = id.lastIndexOf('.')
    return key.startsWith('statement:') ? [`sql:${id.slice(0, dot)}#${id.slice(dot + 1)}`] : []
  }
  return found.map(({ change, part: { key, tag, id, file, line } }) => {
    const touched = new Set([key])
    for (const k of touched) for (const user of usedBy.get(k) ?? []) touched.add(user)
    const own = change === 'removed' ? undefined : node(key).find((n) => a.graph.has(n))
    return { id: own ?? '', change, kind: 'sql', label: `<${tag} id="${id}">`, file, line, nodes: [...touched].flatMap(node), near: [] }
  })
}

// --- entry points --------------------------------------------------------------------------------------------

const handlersOf = (p: Program): Handler[] => [...findEndpoints(p), ...findTriggers(p)]
const nameOf = (h: Handler): string => `${h.http} ${h.path}`

/** What callers from outside notice: addresses that are new, gone or different. */
function compareHandlers(old: Handler[], now: Handler[]): { added: Set<string>; moved: Map<string, string>; removed: EndpointRef[] } {
  // The same address may be handled by another method now, which is no difference to its callers.
  const [before, after] = [new Set(old.map(nameOf)), new Set(now.map(nameOf))]
  const gone = new Map(old.filter((h) => !after.has(nameOf(h))).map((h) => [h.id, h]))
  const added = new Set<string>()
  const moved = new Map<string, string>()
  for (const h of now) {
    if (before.has(nameOf(h))) continue
    const was = gone.get(h.id)
    if (was) moved.set(h.id, nameOf(was))
    else added.add(h.id)
    gone.delete(h.id)
  }
  return { added, moved, removed: [...gone.values()].map(({ id, http, path }) => ({ id, http, path })) }
}
