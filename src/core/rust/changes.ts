// Tells what differs between two versions of Rust and SQL files, and what on the map stands for it.
import type { ChangeItem, Comparison, FileVersions } from '../code'
import { differences, type Difference, type Located } from '../differences'
import { pacer } from '../pace'
import { parse } from '../syntax'
import { readCargo } from './cargo'
import { RustCode, type RustCode as Code } from './code'
import { extractRust } from './extract'
import { RUST_FILES } from './files'
import type { CrateData, RustFileData } from './model'
import { outline, written, type RustPart } from './outline'
import { isModule, isType, Program, type ModuleInfo, type RustFunction, type TypeInfo } from './program'
import type { RustEntry } from './routes'
import { extractorOf } from './starts'
import { createRustParser } from './syntax'
import { Users, type Wanted } from './users'

type Declaration = RustPart & Located & { of: ModuleInfo }

export async function compareRust(code: Code, files: string[], versions: FileVersions): Promise<Comparison> {
  const { program } = code
  const texts: { file: string; was: string | undefined; is: string | undefined }[] = []
  for (const file of files) texts.push({ file, was: versions.before(file), is: await versions.now(file) })
  const others: string[] = []
  const old = { parts: [] as (RustPart & { file: string })[], files: [] as RustFileData[], crates: [] as CrateData[] }
  const now: (RustPart & { file: string })[] = []
  const items: ChangeItem[] = []

  const parser = await createRustParser(versions.wasmDir)
  try {
    const pause = pacer()
    for (const { file, was, is } of texts) {
      if (file.endsWith('.sql')) {
        const id = `sql:${file}`
        if (!versions.isOnMap(id)) others.push(file)
        else if (statement(was) !== statement(is)) items.push({ id, change: was === undefined ? 'added' : 'changed', kind: 'sql', label: file.slice(file.lastIndexOf('/') + 1), file, line: 1, nodes: [id], near: [] })
      } else if (RUST_FILES.code.test(file)) {
        if (is !== undefined) now.push(...parse(parser, is, outline).map((p) => ({ ...p, file })))
        if (was !== undefined) {
          old.parts.push(...parse(parser, was, outline).map((p) => ({ ...p, file })))
          old.files.push(extractRust(parser, file, was))
        }
      } else {
        // What it says about names and places shows in the addresses, and nothing else of it is on the map.
        others.push(file)
        const crate = was === undefined ? null : readCargo(file, was)
        if (crate) old.crates.push(crate)
      }
      await pause()
    }
  } finally {
    parser.delete()
  }

  const changed = new Set(files)
  const byFile = [...program.files.filter((f) => !changed.has(f.file)), ...old.files].sort((a, b) => (a.file < b.file ? -1 : 1))
  const crates = program.manifests.filter((c) => !changed.has(c.dir ? `${c.dir}/Cargo.toml` : 'Cargo.toml'))
  const then = new Program(byFile, [...crates, ...old.crates], [...program.sqlFiles.values()])
  const [before, after] = [placed(old.parts, then), placed(now, program)]
  // Files that no crate takes up: those of tests, and the script of a build.
  others.push(...files.filter((f) => RUST_FILES.code.test(f) && ![then, program].some((p) => modulesOf(p).some((m) => m.file === f))))
  const found = differences(before, after, (p) => [p.kind, p.of.fqn, p.owner, p.trait, p.name].join(' '))
  const isAffected = found.length > 0 || texts.some(({ file, was, is }) => file.endsWith('Cargo.toml') && was !== is)
  if (!isAffected) return { items, before: [], now: [], others }
  const former = new RustCode(then)
  items.push(...(await new Items(code, former, versions).of(found)))
  return { items, before: former.entryPoints.filter(isAddress), now: code.entryPoints.filter(isAddress), others }
}

/** Of what runs without a call only the map knows which part leads to data and is shown. */
const isAddress = (e: RustEntry): boolean => !e.entryType

/** Without comments and layout. */
const statement = (sql = ''): string => sql.replace(/'(?:[^']|'')*'|--[^\n]*|\/\*[\s\S]*?\*\//g, (m) => (m.startsWith("'") ? m : ' ')).replace(/\s+/g, ' ').trim()

const modulesOf = (p: Program): ModuleInfo[] => [...p.modules.values()]

/** Leaves out what is part of no module. */
function placed(parts: (RustPart & { file: string })[], program: Program): Declaration[] {
  const modules = new Map(modulesOf(program).map((m) => [`${m.file} ${m.data.path}`, m]))
  return parts.flatMap((p) => {
    const of = modules.get(`${p.file} ${p.module}`)
    return of ? { ...p, of } : []
  })
}

interface Item extends ChangeItem {
  details: Set<string>
}

/** One item for each changed function or constant, and one for all else that has changed in a type. What is new or gone as a whole is one item. */
class Items {
  private readonly users: Users
  private readonly items = new Map<string, Item>()
  /** By file, module and names, as a declaration has them. */
  private readonly functions: Map<string, RustFunction[]>
  private readonly wanted: Wanted[] = []
  private readonly reshaped: { item: Item; type: TypeInfo; field?: string }[] = []

  constructor(
    private readonly code: Code,
    private readonly former: Code,
    private readonly versions: FileVersions,
  ) {
    this.users = new Users(code)
    this.functions = Map.groupBy([...code.program.functions, ...former.program.functions], (f) => {
      const { impl, owner } = f
      return keyOf({ of: f.module, owner: impl ? impl.data.type.name : isModule(owner) ? '' : owner.data.name, trait: written(impl?.data.trait), name: f.data.name })
    })
  }

  async of(found: Difference<Declaration>[]): Promise<ChangeItem[]> {
    for (const d of found) this.add(d)
    for (const { item, type, field } of this.reshaped) {
      const types = this.users.around(type)
      item.nodes.push(...types.map((t) => `dto:${t.id}`))
      item.near.push(...this.users.handling(types), ...(field === undefined ? [] : this.users.reading(type, field)))
    }
    await this.users.mentioning(this.wanted, (file) => this.versions.now(file))
    for (const w of this.wanted) w.item.near.push(...w.users)
    return [...this.items.values()].map(({ details, nodes, near, ...item }) => {
      const known = [...new Set(nodes)]
      const id = known.find((n) => this.versions.isOnMap(n))
      return { ...item, id: id && !(details.size && id.startsWith('m:')) ? id : '', ...(details.size ? { detail: [...details].join(', ') } : {}), nodes: known, near: [...new Set(near)].filter((n) => !known.includes(n)) }
    })
  }

  private add({ change, part }: Difference<Declaration>): void {
    const isGone = change === 'removed'
    const [own, other] = isGone ? [this.former, this.code] : [this.code, this.former]
    const { kind, name, file, line, of } = part
    // The functions of an impl that is new or gone say it all.
    if (kind === 'impl' && part.holds && change !== 'changed') return
    const owner = part.owner ? typeOf(own.program, part.owner, of) : undefined
    const type = kind === 'type' ? typeOf(own.program, name, of) : owner
    const module = change === 'changed' ? undefined : wholeModule(of, own.program, other.program)
    const whole = module ?? (type && change !== 'changed' && type.file === file && !other.program.types.some((t) => t.id === type.id) ? type : undefined)

    if (whole) {
      const item = this.item(`${whole.id} ${whole.file}`, { change, kind: isModule(whole) ? 'module' : this.kindOfType(whole), label: whole.name, file, line: whole.line })
      if (kind === 'function') item.nodes.push(...this.functionsOf(part).flatMap((f) => this.nodesOf(f)))
      if (kind === 'type' && type) this.reshaped.push({ item, type })
      return
    }
    if (kind === 'function') {
      const functions = this.functionsOf(part)
      const [f] = functions
      if (!f) return
      const item = this.item(`m ${f.id} ${file}`, { change, kind: own.kindOf(f), label: `${f.owner.name}.${f.name}`, file, line })
      item.nodes.push(...functions.flatMap((x) => this.nodesOf(x)))
      item.near.push(...functions.flatMap((x) => this.affectedBy(x)))
      // From, Serialize, Display: run without a call that can be seen, wherever the type is used.
      if (f.impl?.trait && !f.impl.trait.item && owner && !extractorOf(owner)) this.reshaped.push({ item, type: owner })
    } else if (kind === 'type' || kind === 'field') {
      const label = type?.name ?? (part.owner || name)
      const item = this.item(`t ${of.fqn} ${label} ${file}`, { change: 'changed', kind: type ? this.kindOfType(type) : 'type', label, file, line })
      if (kind === 'field') item.details.add(name)
      if (type) this.reshaped.push({ item, type, ...(kind === 'field' ? { field: name } : {}) })
      else if (kind === 'type') this.wanted.push({ item, name, isMeant: (x) => !!x && 'alias' in x && x.module.fqn === of.fqn && x.alias.name === name, users: [] })
      if (type?.kind === 'trait') item.nodes.push(...type.methods.flatMap((f) => this.nodesOf(f)))
    } else if (kind === 'impl') {
      const label = [part.trait.replace(/<.*/, '').split('::').at(-1), part.owner.split('::').at(-1)].filter(Boolean).join(' for ')
      const item = this.item(`i ${of.fqn} ${label} ${file}`, { change, kind: owner ? this.kindOfType(owner) : 'type', label, file, line })
      item.nodes.push(...of.data.impls.length ? this.implFunctions(part, own.program).flatMap((f) => this.nodesOf(f)) : [])
      if (owner) this.reshaped.push({ item, type: owner })
    } else if (part.isTable) {
      const fqn = `${of.fqn}::${name}`
      const item = this.item(`table ${fqn} ${file}`, { change, kind: 'type', label: name, file, line })
      // orders::id, or orders alone where all of orders::dsl is brought in
      this.wanted.push({ item, name, isMeant: (x) => (isModule(x) ? x.fqn === fqn : isType(x) && x.name === 'table' && x.module.fqn === fqn), users: [] })
    } else {
      const isMacro = kind === 'macro'
      const item = this.item(`${kind} ${of.fqn} ${part.owner} ${name} ${file}`, { change, kind: isMacro ? 'function' : 'constant', label: isMacro ? `${name}!` : `${owner?.name ?? of.name}.${name}`, file, line })
      if (isMacro) this.wanted.push({ item, name: `${name}!`, isMeant: () => true, users: [] })
      for (const constant of isMacro ? (part.declares ?? []) : [name]) {
        this.wanted.push({ item, name: constant, isMeant: (x) => !!x && 'const' in x && x.const.name === constant && x.module.fqn === of.fqn, users: [] })
      }
    }
  }

  private item(key: string, item: Pick<Item, 'change' | 'kind' | 'label' | 'file' | 'line'>): Item {
    const known = this.items.get(key)
    if (known) return known
    const added: Item = { id: '', ...item, nodes: [], near: [], details: new Set() }
    this.items.set(key, added)
    return added
  }

  private kindOfType(t: TypeInfo): ChangeItem['kind'] {
    return this.versions.isOnMap(`dto:${t.id}`) ? 'dto' : 'type'
  }

  private functionsOf(part: Declaration): RustFunction[] {
    return this.functions.get(keyOf(part)) ?? []
  }

  private implFunctions(part: Declaration, program: Program): RustFunction[] {
    return program.functions.filter((f) => f.module.fqn === part.of.fqn && f.impl && f.impl.data.type.name === part.owner && written(f.impl.data.trait) === part.trait)
  }

  /** A function without a body stands for those that implement it. */
  private nodesOf(f: RustFunction): string[] {
    return f.hasBody ? [`m:${f.id}`] : this.code.implementations(f.id).map((x) => `m:${x.id}`)
  }

  /** Handlers that it affects without being called by them. */
  private affectedBy(f: RustFunction): string[] {
    const { code, former } = this
    // Takes something out of the request for them.
    if (!isModule(f.owner) && extractorOf(f.owner) === f) return this.users.taking(f.owner)
    // Puts addresses together: those that are new or different are its work.
    if (!code.resolver.calls(f).some((c) => c.type?.name === 'Router')) return []
    this.moved ??= movedHandlers(former.entryPoints, code.entryPoints)
    return this.moved
  }
  private moved?: string[]
}

const keyOf = ({ of, owner, trait, name }: Pick<Declaration, 'of' | 'owner' | 'trait' | 'name'>): string => [of.fqn, owner, trait, name].join('|')

const typeOf = (program: Program, name: string, m: ModuleInfo): TypeInfo | undefined => program.type({ name }, { module: m })?.item

/** The outermost module of a file that is only there in one of the versions. */
function wholeModule(m: ModuleInfo, own: Program, other: Program): ModuleInfo | undefined {
  if (other.modules.has(m.fqn)) return undefined
  const parent = own.modules.get(m.fqn.slice(0, Math.max(0, m.fqn.lastIndexOf('::'))))
  return (parent?.file === m.file ? wholeModule(parent, own, other) : undefined) ?? m
}

function movedHandlers(before: readonly RustEntry[], now: readonly RustEntry[]): string[] {
  const addresses = new Set(before.map((e) => `${e.http} ${e.path}`))
  return now.filter((e) => isAddress(e) && !addresses.has(`${e.http} ${e.path}`)).map((e) => `m:${e.method.id}`)
}
