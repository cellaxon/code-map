// Tells what differs between two versions of Java and mapper files, and what on the map stands for it.
import type { ChangeItem, Comparison, FileVersions } from '../code'
import { differences, type Change, type Difference, type Located } from '../differences'
import { pacer } from '../pace'
import { parse } from '../syntax'
import type { ChangedCode } from '../types'
import { entryPointsOf, type JavaCode as Code } from './code'
import type { Handler } from './endpoints'
import { extractFile } from './extract-java'
import { mapperParts } from './extract-mapper'
import { JAVA_FILES } from './files'
import type { JavaFileData, MapperElement } from './model'
import { outline, type JavaPart } from './outline'
import { Program, selfType, type ClassInfo, type MethodInfo } from './program'
import { createJavaParser } from './syntax'

type JavaDeclaration = JavaPart & Located
type MapperDeclaration = Omit<MapperElement, 'uses'> & Located

export async function compareJava({ program, entryPoints }: Code, files: string[], { wasmDir, before, now: current, isOnMap }: FileVersions): Promise<Comparison> {
  const old = { java: [] as JavaDeclaration[], mapper: [] as MapperDeclaration[], units: [] as JavaFileData[] }
  const now = { java: [] as JavaDeclaration[], mapper: [] as MapperDeclaration[] }
  const others: string[] = []
  const parser = await createJavaParser(wasmDir)
  try {
    const pause = pacer()
    for (const file of files) {
      const at = <T extends object>(parts: T[]): (T & { file: string })[] => parts.map((p) => ({ ...p, file }))
      const was = before(file)
      const is = await current(file)
      if (JAVA_FILES.code.test(file)) {
        if (is !== undefined) now.java.push(...at(parse(parser, is, outline)))
        if (was === undefined) continue
        parse(parser, was, (root) => {
          old.java.push(...at(outline(root)))
          old.units.push(extractFile(root, file))
        })
      } else {
        const [then, today] = [at(mapperParts(was ?? '')), at(mapperParts(is ?? ''))]
        if (!then.length && !today.length) others.push(file)
        old.mapper.push(...then)
        now.mapper.push(...today)
      }
      await pause()
    }
  } finally {
    parser.delete()
  }

  const changed = new Set(files)
  const units = [...new Set(program.classes.map((c) => c.unit))].filter((u) => !changed.has(u.file))
  const then = new Program([...units, ...old.units], [])
  const java = differences(old.java, now.java, (p) => `${p.kind} ${p.cls}#${p.name}`)
  const mapper = differences(old.mapper, now.mapper, (p) => p.key)
  return {
    items: [...javaItems(program, isOnMap, then, java, now.java, entryPoints), ...mapperItems(program, isOnMap, mapper)],
    before: java.length ? entryPointsOf(then) : [],
    now: java.length ? entryPoints : [],
    others,
  }
}

type IsOnMap = FileVersions['isOnMap']

// --- Java ------------------------------------------------------------------------------------------------

/** What makes up a data type besides its fields: constructors, getters and setters. */
const SHAPING = /^(?:<init>\(|(?:get|is)[A-Z]\w*\(\)|set[A-Z]\w*\([^,()]+\))/
/** Methods with these annotations run before every handler of their controller. */
const BEFORE_HANDLERS = new Set(['InitBinder', 'ModelAttribute'])

/** One item for each changed method, and one for all else that has changed in a class. A class that is new or gone is one item. */
function javaItems(program: Program, isOnMap: IsOnMap, then: Program, found: Difference<JavaDeclaration>[], now: JavaDeclaration[], handlers: readonly Handler[]): ChangeItem[] {
  const classes = new Map(program.classes.map((c) => [`${c.file} ${c.fqn}`, c]))
  const types = new Types(program, isOnMap)
  const whole = new Map(found.filter((d) => d.part.kind === 'class' && d.change !== 'changed').map((d) => [`${d.part.file} ${d.part.cls}`, d]))
  /** The class or one around it that is new or gone. */
  const wholeOf = (p: JavaDeclaration, change: Change): Difference<JavaDeclaration> | undefined => {
    for (let name = p.cls; name; name = name.slice(0, Math.max(0, name.lastIndexOf('.')))) {
      const d = whole.get(`${p.file} ${name}`)
      if (d?.change === change) return d
    }
    return undefined
  }
  const roleOf = (cls: ClassInfo | undefined, p: Program): ChangedCode['kind'] => (!cls ? 'class' : p === program && types.isDto(cls) ? 'dto' : p.role(cls))
  const items = new Map<string, ChangeItem & { details: Set<string> }>()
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
    const id = known.find((n) => isOnMap(n))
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
function users(cls: ClassInfo, field: string, now: JavaDeclaration[], classes: Map<string, ClassInfo>): MethodInfo[] {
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

  constructor(
    private readonly program: Program,
    private readonly isOnMap: IsOnMap,
  ) {}

  isDto(cls: ClassInfo): boolean {
    return this.isOnMap(`dto:${cls.id}`)
  }

  /** The type itself and all in which its change shows; nothing for what is not data. */
  around(cls: ClassInfo): ClassInfo[] {
    const { program } = this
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
    return `${this.program.role(cls) === 'entity' ? 'entity' : 'dto'}:${cls.id}`
  }

  /** Methods with a variable of one of the types: what they return may hold it without saying so. */
  handling(types: ClassInfo[]): string[] {
    const { program } = this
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
      const { program } = this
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

function mapperItems(program: Program, isOnMap: IsOnMap, found: Difference<MapperDeclaration>[]): ChangeItem[] {
  if (!found.length) return []
  const usedBy = new Map<string, string[]>()
  for (const { elements } of program.mappers) for (const e of elements) for (const u of e.uses) usedBy.set(u, [...(usedBy.get(u) ?? []), e.key])
  const node = (key: string): string[] => {
    const id = key.slice(key.indexOf(':') + 1)
    const dot = id.lastIndexOf('.')
    return key.startsWith('statement:') ? [`sql:${id.slice(0, dot)}#${id.slice(dot + 1)}`] : []
  }
  return found.map(({ change, part: { key, tag, id, file, line } }) => {
    const touched = new Set([key])
    for (const k of touched) for (const user of usedBy.get(k) ?? []) touched.add(user)
    const own = change === 'removed' ? undefined : node(key).find((n) => isOnMap(n))
    return { id: own ?? '', change, kind: 'sql', label: `<${tag} id="${id}">`, file, line, nodes: [...touched].flatMap(node), near: [] }
  })
}
