import type { ChangedCode } from './types'

export type Change = ChangedCode['change']
/** A declaration of a file as text. */
export interface Located {
  file: string
  line: number
  text: string
}
export interface Difference<T> {
  change: Change
  /** The current version, or the last one of what is gone. */
  part: T
}

/** Pairs up two versions by key. When several share one, those in the same file belong together. */
export function differences<T extends Located>(old: T[], now: T[], keyOf: (part: T) => string): Difference<T>[] {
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
