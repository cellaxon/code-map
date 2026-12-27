// Records an agent or a person adds on top of the static analysis, kept in the analysed project at
// .codemap/links.json. The file is shared by several processes and may arrive through a pull request,
// so it is written under a lock, replaced atomically, and validated when read.
import { createHash, randomBytes } from 'node:crypto'
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { CodeMapError } from './errors'

export const STORE_DIR = '.codemap'
export const STORE_FILE = `${STORE_DIR}/links.json`
const VERSION = 1

export const ENTRY_TYPES = ['filter', 'interceptor', 'graphql', 'validator', 'scheduler', 'listener', 'startup', 'other'] as const
export type EntryType = (typeof ENTRY_TYPES)[number]

interface RecordBase {
  id: string
  /** Where the evidence was when the record was written. */
  file: string
  line: number
  /** The evidence line itself; used to follow it when the code around it moves. */
  snippet: string
  /** Hash of the evidence method, whitespace normalised. */
  hash: string
  note: string
  addedBy: 'agent' | 'human'
  addedAt: string
  confirmed?: boolean
  confirmedAt?: string
}
export interface EntryRecord extends RecordBase {
  type: 'entry'
  entryType: EntryType
  name: string
  /** Method ID. */
  method: string
  /** Endpoint IDs this entry point runs as part of, or "*". */
  appliesTo: string[]
}
export interface LinkRecord extends RecordBase {
  type: 'link'
  /** Method IDs. */
  from: string
  to: string
}
/** Someone looked at a gap and found nothing to add. It is listed again when the question is another one. */
export interface CheckedRecord extends RecordBase {
  type: 'checked'
  /** Method ID. */
  method: string
  /** What was asked at this line, see `questionOf`. */
  about: string[]
}
export type CodeRecord = EntryRecord | LinkRecord | CheckedRecord
/** The method that holds the evidence. */
export const evidenceOf = (r: Pick<EntryRecord, 'type' | 'method'> | Pick<LinkRecord, 'type' | 'from'> | Pick<CheckedRecord, 'type' | 'method'>): string => (r.type === 'link' ? r.from : r.method)

/** The question an entry point candidate asks. */
export const WHO_CALLS = 'entry'
/** Short, and the same for as long as the same targets come into question. */
export function questionOf({ note, label, detail }: { note: string; label: string; detail?: string }): string {
  const targets = label.split(' → ')[1]
  const asked = targets ? targets.split(', ').sort().join() : `${label} ${detail ?? ''}`
  return `${note}:${createHash('sha256').update(asked).digest('hex').slice(0, 12)}`
}

export type StoreProblem = 'unreadable' | 'version' | 'invalidEntries'
export interface LoadedRecords {
  entries: CodeRecord[]
  problem?: StoreProblem
}

const isString = (v: unknown): v is string => typeof v === 'string'

function valid(e: unknown): e is CodeRecord {
  if (typeof e !== 'object' || e === null) return false
  const r = e as Record<string, unknown>
  if (![r.id, r.file, r.snippet, r.hash, r.note, r.addedAt].every(isString)) return false
  if (typeof r.line !== 'number' || (r.addedBy !== 'agent' && r.addedBy !== 'human')) return false
  if (r.type === 'link') return isString(r.from) && isString(r.to)
  if (r.type === 'checked') return isString(r.method) && Array.isArray(r.about) && r.about.every(isString)
  return (
    r.type === 'entry' && isString(r.name) && isString(r.method) && (ENTRY_TYPES as readonly unknown[]).includes(r.entryType) &&
    Array.isArray(r.appliesTo) && r.appliesTo.every(isString)
  )
}

/** Never throws: a broken record file must not keep the map from being shown. */
export function loadRecords(root: string): LoadedRecords {
  const path = join(root, STORE_FILE)
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch {
    return existsSync(path) ? { entries: [], problem: 'unreadable' } : { entries: [] }
  }
  let data: unknown
  try {
    data = JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    return { entries: [], problem: 'unreadable' }
  }
  const { version, entries } = (data ?? {}) as { version?: unknown; entries?: unknown }
  if (version !== VERSION) return { entries: [], problem: 'version' }
  if (!Array.isArray(entries)) return { entries: [], problem: 'unreadable' }
  const good = entries.filter(valid)
  return good.length === entries.length ? { entries: good } : { entries: good, problem: 'invalidEntries' }
}

const pause = (ms: number): void => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}
const LOCK_WAIT_MS = 5_000
const LOCK_STALE_MS = 10_000

function withLock<T>(root: string, run: () => T): T {
  const lock = join(root, `${STORE_FILE}.lock`)
  const deadline = Date.now() + LOCK_WAIT_MS
  for (;;) {
    try {
      closeSync(openSync(lock, 'wx'))
      break
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code
      // Windows reports EPERM while another process is deleting the lock file.
      if (code !== 'EEXIST' && code !== 'EPERM') throw e
      let age = 0
      try {
        age = Date.now() - statSync(lock).mtimeMs
      } catch {
        // gone already
      }
      if (age > LOCK_STALE_MS) rmSync(lock, { force: true })
      else if (Date.now() > deadline) throw new CodeMapError('storeBusy')
      else pause(15)
    }
  }
  try {
    return run()
  } finally {
    rmSync(lock, { force: true, maxRetries: 5, retryDelay: 20 })
  }
}

/** Re-reads the file, applies the change to what is there now, and replaces the file in one step. */
export function updateRecords(root: string, change: (entries: CodeRecord[]) => CodeRecord[]): void {
  mkdirSync(join(root, STORE_DIR), { recursive: true })
  withLock(root, () => {
    const { entries, problem } = loadRecords(root)
    // Writing now would destroy records we cannot read.
    if (problem) throw new CodeMapError(problem === 'version' ? 'storeVersion' : 'storeUnreadable')
    const path = join(root, STORE_FILE)
    const temp = `${path}.${process.pid}-${randomBytes(4).toString('hex')}.tmp`
    writeFileSync(temp, `${JSON.stringify({ version: VERSION, entries: change(entries) }, null, 2)}\n`)
    for (let attempt = 0; ; attempt++) {
      try {
        renameSync(temp, path)
        return
      } catch (e) {
        if (attempt >= 20) {
          rmSync(temp, { force: true })
          throw e
        }
        pause(25) // another process has the file open
      }
    }
  })
}

export const newRecordId = (): string => `r${randomBytes(5).toString('hex')}`
/** The date where the user is. `toISOString` gives the date in UTC, which is another day for part of the day. */
export function today(): string {
  const now = new Date()
  const two = (n: number): string => String(n).padStart(2, '0')
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`
}

export function removeRecord(root: string, id: string): void {
  updateRecords(root, (entries) => {
    if (!entries.some((e) => e.id === id)) throw new CodeMapError('noRecord', { id })
    return entries.filter((e) => e.id !== id)
  })
}

export function updateRecord(root: string, id: string, change: Partial<RecordBase>): void {
  updateRecords(root, (entries) => {
    if (!entries.some((e) => e.id === id)) throw new CodeMapError('noRecord', { id })
    return entries.map((e) => (e.id === id ? { ...e, ...change } : e))
  })
}

// --- evidence --------------------------------------------------------------------------------------

const normalise = (text: string): string => text.replace(/\s+/g, ' ').trim()

export interface Range {
  start: number
  endLine: number
}

/** Insensitive to indentation, blank lines and line endings, and to anything outside the method. */
export function rangeHash(lines: string[], { start, endLine }: Range): string {
  return createHash('sha256').update(normalise(lines.slice(start - 1, endLine).join('\n'))).digest('hex').slice(0, 16)
}

export const snippetAt = (lines: string[], line: number): string => normalise(lines[line - 1] ?? '')

/** The line inside the range that still reads like the snippet, the closest one to `near` if several do. */
export function findSnippet(lines: string[], { start, endLine }: Range, snippet: string, near: number): number | null {
  if (!snippet) return null
  let best: number | null = null
  for (let line = start; line <= endLine; line++) {
    if (snippetAt(lines, line) !== snippet) continue
    if (best === null || Math.abs(line - near) < Math.abs(best - near)) best = line
  }
  return best
}
