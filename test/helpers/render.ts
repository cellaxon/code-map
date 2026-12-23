import type { Analysis } from '../../src/core/analyze'
import type { FlowEdge, FlowNode } from '../../src/core/types'

const tags = (x: Partial<FlowNode & FlowEdge>, names: (string | undefined | false)[] = []): string => {
  const all = [...names, x.op, x.io, x.uncertain && 'uncertain', x.source, x.stale && 'stale', x.confirmed && 'confirmed', x.note].filter(Boolean)
  return all.length ? ` [${all.join(' ')}]` : ''
}

/** The whole map as readable text, for expected-output files. */
export function render(a: Analysis): string {
  const out: string[] = []
  const { endpoints, gaps } = a.summary
  for (const e of endpoints) {
    const flow = a.flow(e.id)
    out.push(`# ${e.http} ${e.path}`, `id ${e.id}`)
    const short = new Map(flow.nodes.map((n, i) => [n.id, i]))
    for (const n of flow.nodes) out.push(`  ${short.get(n.id)} ${'  '.repeat(n.depth)}${n.kind} ${n.label}${tags(n)}${n.sub ? ` (${n.sub})` : ''} ${n.file.split('/').pop()}:${n.line}  ${n.id}`)
    for (const x of flow.edges) out.push(`  ${short.get(x.from)} -> ${short.get(x.to)}${x.line ? ` line ${x.line}` : ''}${tags(x, [x.via && `via ${x.via}`])}`)
    out.push('')
  }
  out.push('# gaps')
  for (const c of gaps.entryCandidates) out.push(`candidate ${c.id} ${c.annotations.join(' ')} -> ${c.reaches.join(', ')}`)
  for (const u of gaps.uncertain) out.push(`uncertain ${u.note}: ${u.label}${u.detail ? ` (${u.detail})` : ''} ${u.file.split('/').pop()}:${u.line}`)
  for (const f of gaps.files) out.push(`file ${f.reason} ${f.file.split('/').pop()}:${f.line ?? '-'}`)
  for (const s of gaps.unusedStatements) out.push(`unused ${s.statement} ${s.file.split('/').pop()}:${s.line}`)
  return `${out.join('\n')}\n`
}
