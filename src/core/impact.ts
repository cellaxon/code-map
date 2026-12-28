// Which APIs a change of the code touches: compares two versions of the changed files declaration by
// declaration, so that comments, formatting and code that only moved do not count, and follows what is left.
import type { Analysis } from './analyze'
import type { EntryPoint } from './code'
import { changesSince } from './git'
import { loadSource, rulesFor } from './source-files'
import type { AffectedApi, EndpointRef, Impact } from './types'

export async function impactOf(a: Analysis, base: string): Promise<Impact> {
  const { bases, files, before } = await changesSince(a.root, base)
  const rules = a.languages.map((l) => l.files)
  const others = files.filter((f) => !rulesFor(f, rules) && !f.startsWith('.codemap/'))
  const former = await before(files.filter((f) => rulesFor(f, rules)))
  const source = {
    wasmDir: a.wasmDir,
    before: (file: string) => former.get(file),
    now: (file: string) => loadSource(a.root, file).then((s) => s.text, () => undefined),
    isOnMap: (node: string) => a.graph.has(node),
  }
  const found = []
  for (const [i, { files: own }] of a.languages.entries()) {
    const changed = files.filter((f) => rulesFor(f, rules) === own)
    const comparison = changed.length ? await a.code.parts[i]?.compare(changed, source) : undefined
    if (comparison) found.push(comparison)
  }
  others.push(...found.flatMap((c) => c.others))
  const items = found.flatMap((c) => c.items).sort((x, y) => (x.file < y.file ? -1 : Number(x.file > y.file)))
  const entries = compareEntryPoints(found.flatMap((c) => c.before), found.flatMap((c) => c.now))
  const { reached, marks } = a.graph.impact(items)

  const apis: AffectedApi[] = a.summary.endpoints.flatMap((e) => {
    const hit = reached.get(e.id)
    const was = entries.moved.get(e.id)
    const state = entries.added.has(e.id) ? 'added' : was ? 'moved' : undefined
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
    removed: entries.removed,
    code: items.map(({ nodes: _, near: __, ...item }, i) => ({ ...item, apis: counts[i] ?? 0 })),
    others: others.sort(),
    marks,
  }
}

const nameOf = (e: EntryPoint): string => `${e.http} ${e.path}`

/** What callers from outside notice: addresses that are new, gone or different. */
function compareEntryPoints(old: EntryPoint[], now: EntryPoint[]): { added: Set<string>; moved: Map<string, string>; removed: EndpointRef[] } {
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
