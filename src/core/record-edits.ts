// Adding and confirming records. A record is accepted only when it points at code the analysis can see.
import type { Analysis } from './analyze'
import { CodeMapError } from './errors'
import type { ClassInfo, MethodInfo } from './java/program'
import {
  ENTRY_TYPES,
  evidenceOf,
  newRecordId,
  questionOf,
  rangeHash,
  removeRecord,
  snippetAt,
  timestamp,
  updateRecord,
  updateRecords,
  WHO_CALLS,
  type CheckedRecord,
  type CodeRecord,
  type EntryRecord,
  type EntryType,
  type LinkRecord,
  type Range,
} from './records'
import { readSource, splitLines } from './source-files'

export interface EntryPointInput {
  type: string
  name: string
  class: string
  /** Name, or name with parameter types when it is overloaded: "handle(String)". */
  method: string
  /** "METHOD /path", an endpoint ID, or "*". */
  appliesTo?: string[]
  note?: string
}
export interface LinkInput {
  fromClass: string
  fromMethod: string
  toClass: string
  toMethod: string
  /** Line inside the calling method that shows the connection. */
  line: number
  note?: string
}
export interface CheckedInput {
  class: string
  /** Absent for the gaps about the class itself. One of those is meant by a method that the class only inherits. */
  method?: string
  /** Line of an uncertain connection in a method. */
  line?: number
  note: string
}
type Author = 'agent' | 'human'

const readLines = (a: Analysis, file: string): string[] => splitLines(readSource(a.root, file).text)
const linesOf = (a: Analysis, m: MethodInfo): string[] => readLines(a, m.owner.file)

/** What a note on a gap is attached to: a method, or the line that declares a class. */
interface Subject extends Range {
  id: string
  file: string
}
const ofMethod = ({ id, owner, start, endLine }: MethodInfo): Subject => ({ id, file: owner.file, start, endLine })
const ofClass = ({ id, file, line }: ClassInfo): Subject => ({ id, file, start: line, endLine: line })

function findClass(a: Analysis, className: string): ClassInfo {
  const classes = a.classesNamed(className.trim())
  const [cls] = classes
  if (!cls) throw new CodeMapError('classNotFound', { class: className })
  if (classes.length > 1) throw new CodeMapError('classAmbiguous', { class: className, candidates: classes.map((c) => c.id).join(', ') })
  return cls
}

function methodsNamed(cls: ClassInfo, method: string): MethodInfo[] {
  const wanted = method.replace(/\s+/g, '')
  return cls.methods.filter((m) => m.name === wanted || m.id.slice(m.id.indexOf('#') + 1) === wanted)
}

function findMethods(a: Analysis, className: string, method: string): MethodInfo[] {
  const cls = findClass(a, className)
  const byName = methodsNamed(cls, method)
  if (byName.length) return byName
  throw new CodeMapError('methodNotFound', { class: cls.fqn, method, methods: [...new Set(cls.methods.map((m) => m.name))].join(', ') })
}

function single(found: MethodInfo[], method: string): MethodInfo {
  const [first] = found
  if (first && found.length === 1) return first
  throw new CodeMapError('methodAmbiguous', { method, candidates: found.map((m) => m.id.slice(m.id.indexOf('#') + 1)).join(', ') })
}

export function addEntryPoint(a: Analysis, input: EntryPointInput, by: Author = 'agent'): EntryRecord {
  if (!(ENTRY_TYPES as readonly string[]).includes(input.type)) throw new CodeMapError('entryType', { types: ENTRY_TYPES.join(', ') })
  const name = input.name?.trim()
  if (!name) throw new CodeMapError('nameRequired')
  const found = findMethods(a, input.class ?? '', input.method ?? '')
  const withBody = found.filter((m) => m.hasBody)
  if (!withBody.length) throw new CodeMapError('noBody', { method: input.method })
  const m = single(withBody, input.method)
  const appliesTo = endpointIds(a, input.appliesTo ?? [])
  const record: EntryRecord = {
    id: newRecordId(),
    type: 'entry',
    entryType: input.type as EntryType,
    name,
    method: m.id,
    appliesTo,
    file: m.owner.file,
    line: m.line,
    snippet: snippetAt(linesOf(a, m), m.line),
    hash: rangeHash(linesOf(a, m), m),
    note: input.note ?? '',
    addedBy: by,
    addedAt: timestamp(),
  }
  updateRecords(a.root, (entries) => {
    const same = entries.find((e) => e.type === 'entry' && e.method === record.method && e.name === name)
    if (same) throw new CodeMapError('duplicate', { id: same.id })
    return [...entries, record]
  })
  return record
}

function endpointIds(a: Analysis, wanted: string[]): string[] {
  const own = a.graph.endpoints.filter((e) => !e.source)
  const unknown: string[] = []
  const ids = wanted.flatMap((w) => {
    if (w === '*') return ['*']
    const hits = own.filter((e) => e.id === w || `${e.http} ${e.path}`.toLowerCase() === w.trim().toLowerCase())
    if (!hits.length) unknown.push(w)
    return hits.map((e) => e.id)
  })
  if (unknown.length) throw new CodeMapError('unknownEndpoints', { endpoints: unknown.join(', ') })
  return [...new Set(ids)]
}

export function addLink(a: Analysis, input: LinkInput, by: Author = 'agent'): LinkRecord {
  const candidates = findMethods(a, input.fromClass ?? '', input.fromMethod ?? '').filter((m) => m.hasBody)
  if (!candidates.length) throw new CodeMapError('noBody', { method: input.fromMethod })
  const line = Number(input.line)
  // The line also tells overloads apart.
  const from = candidates.find((m) => line >= m.start && line <= m.endLine)
  if (!from) throw new CodeMapError('lineOutside', { line: String(input.line), ranges: candidates.map((m) => `${m.start}-${m.endLine}`).join(', ') })
  const to = callee(a, input)
  const lines = linesOf(a, from)
  const record: LinkRecord = {
    id: newRecordId(),
    type: 'link',
    from: from.id,
    to: to.id,
    file: from.owner.file,
    line,
    snippet: snippetAt(lines, line),
    hash: rangeHash(lines, from),
    note: input.note ?? '',
    addedBy: by,
    addedAt: timestamp(),
  }
  updateRecords(a.root, (entries) => {
    const same = entries.find((e) => e.type === 'link' && e.from === record.from && e.to === record.to)
    if (same) throw new CodeMapError('duplicate', { id: same.id })
    return [...entries, record]
  })
  return record
}

/** Someone looked at a gap, and the code has nothing that could be added. */
export function markChecked(a: Analysis, input: CheckedInput, by: Author = 'agent'): CheckedRecord {
  const note = input.note?.trim()
  if (!note) throw new CodeMapError('reasonRequired')
  const cls = findClass(a, input.class ?? '')
  const method = input.method?.trim() ?? ''
  if (!method || !methodsNamed(cls, method).length) return markClassChecked(a, cls, method, note, by)
  const found = findMethods(a, input.class, method)
  const { uncertain, entryCandidates } = a.graph.gaps
  const places = uncertain.flatMap((gap) => [gap, ...(gap.also ?? [])].map(({ file, line }) => ({ gap, file, line })))
  const within = (m: MethodInfo): typeof places => places.filter((p) => p.file === m.owner.file && p.line >= m.start && p.line <= m.endLine)
  const m = input.line === undefined ? single(found, method) : found.find((x) => Number(input.line) >= x.start && Number(input.line) <= x.endLine)
  if (!m) throw new CodeMapError('lineOutside', { line: String(input.line), ranges: found.map((x) => `${x.start}-${x.endLine}`).join(', ') })
  const line = input.line === undefined ? m.line : Number(input.line)
  const about = [...new Set(within(m).filter((p) => p.line === line).map((p) => questionOf(p.gap)))]
  if (line === m.line && entryCandidates.some((c) => c.id === m.id)) about.push(WHO_CALLS)
  if (!about.length) throw new CodeMapError('noGap', { method: `${m.owner.name}.${m.name}`, line: String(line), lines: [...new Set(within(m).map((p) => p.line))].join(', ') || '-' })
  return addChecked(a, ofMethod(m), line, about, note, by)
}

/** The same for the gaps about the class itself. A method is the inherited one that the gap is about. */
function markClassChecked(a: Analysis, cls: ClassInfo, method: string, note: string, by: Author): CheckedRecord {
  const { file, line } = cls
  const isMeant = (label: string): boolean => (method ? label === `${cls.name}.${method}` : !a.methodAt(file, line))
  const about = a.graph.gaps.uncertain.filter((u) => u.file === file && u.line === line && isMeant(u.label)).map(questionOf)
  // Tells that there is no such method.
  if (!about.length && method) findMethods(a, cls.id, method)
  if (!about.length) throw new CodeMapError('noClassGap', { class: cls.name })
  return addChecked(a, ofClass(cls), line, [...new Set(about)], note, by)
}

/** A person says the same about one gap of the list, with or without a reason. */
export function checkGap(a: Analysis, { file, line, label, note }: { file: string; line: number; /** Of an uncertain connection; absent for an entry point candidate. */ label?: string; note: string }): CheckedRecord {
  const { uncertain, entryCandidates } = a.graph.gaps
  const isHere = (p: { file: string; line: number }): boolean => p.file === file && p.line === line
  const gap = label === undefined ? undefined : uncertain.find((u) => isHere(u) && u.label === label)
  const about = gap ? questionOf(gap) : label === undefined && entryCandidates.some(isHere) ? WHO_CALLS : undefined
  const m = a.program.methodById.get(a.methodAt(file, line)?.id.slice(2) ?? '')
  const cls = m ? undefined : a.classAt(file, line)
  const subject = m ? ofMethod(m) : cls && ofClass(cls)
  if (!about || !subject) throw new CodeMapError('gapGone')
  return addChecked(a, subject, line, [about], note.trim(), 'human')
}

function addChecked(a: Analysis, subject: Subject, line: number, about: string[], note: string, by: Author): CheckedRecord {
  const { id: method, file } = subject
  const lines = readLines(a, file)
  const record: CheckedRecord = {
    id: newRecordId(), type: 'checked', method, about, file, line, snippet: snippetAt(lines, line), hash: rangeHash(lines, subject), note, addedBy: by, addedAt: timestamp(),
    // Whoever says it has looked at the code.
    ...(by === 'human' ? { confirmed: true, confirmedAt: timestamp() } : {}),
  }
  // What was said about the same place before is about code that has changed since.
  const outdated = new Set(a.records.filter((r) => r.type === 'checked' && r.status === 'stale' && r.method === method && r.line === line).map((r) => r.id))
  // The same may be said twice before the code is analysed again.
  const isSame = (e: CodeRecord): boolean => e.type === 'checked' && e.method === method && e.line === line && e.about.join() === about.join()
  updateRecords(a.root, (entries) => [...entries.filter((e) => !outdated.has(e.id) && !isSame(e)), record])
  return record
}

/** Takes back that a gap needs nothing. */
export function uncheckGap(a: Analysis, id: string): void {
  if (a.records.find((r) => r.id === id)?.type !== 'checked') throw new CodeMapError('noRecord', { id })
  removeRecord(a.root, id)
}

/** The called method. For an interface with one implementation that is the implementation. */
function callee(a: Analysis, input: LinkInput): MethodInfo {
  const { program } = a
  const to = single(findMethods(a, input.toClass ?? '', input.toMethod ?? ''), input.toMethod)
  const role = program.role(to.owner)
  if (to.hasBody || role === 'mapper' || role === 'repository') return to
  const signature = to.id.slice(to.id.indexOf('#'))
  const impls = program.implementersOf(to.owner).flatMap((c) => c.methods.filter((m) => m.hasBody && m.id.endsWith(signature)))
  if (impls.length > 1) throw new CodeMapError('severalImpl', { method: `${to.owner.name}.${to.name}`, candidates: impls.map((m) => m.owner.fqn).join(', ') })
  return impls[0] ?? to
}

/** A person looked at the record and the code and agrees: pin the evidence to the current code. */
export function confirmRecord(a: Analysis, id: string): void {
  const r = a.records.find((x) => x.id === id)
  if (!r) throw new CodeMapError('noRecord', { id })
  const m = a.program.methodById.get(evidenceOf(r))
  const cls = r.type === 'checked' ? a.program.classById.get(r.method) : undefined
  const evidence = m ? ofMethod(m) : cls && ofClass(cls)
  if (!evidence || r.status === 'broken') throw new CodeMapError('recordBroken', { id })
  const lines = readLines(a, evidence.file)
  // A link whose evidence line is gone cannot be confirmed as it stands: it has to be recorded again.
  if (r.type !== 'entry' && r.status === 'stale') throw new CodeMapError('evidenceGone', { id })
  const known = new Set(['*', ...a.graph.endpoints.map((e) => e.id)])
  if (r.type === 'entry' && !r.appliesTo.every((e) => known.has(e))) throw new CodeMapError('evidenceGone', { id })
  updateRecord(a.root, id, {
    confirmed: true,
    confirmedAt: timestamp(),
    file: evidence.file,
    line: r.line,
    snippet: snippetAt(lines, r.line),
    hash: rangeHash(lines, evidence),
  })
}
