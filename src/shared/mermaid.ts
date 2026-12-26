import type { Flow, FlowNode } from '../core/types'

/** Mermaid reads "#quot;" and the like; anything else that means something to it or to HTML is written that way. */
const escape = (text: string): string => text.replace(/[#"<>&`]/g, (c) => `#${c.charCodeAt(0)};`)

/** The brackets that give a node its shape. */
const shapeOf = ({ kind }: FlowNode): [string, string] =>
  kind === 'endpoint' ? ['([', '])'] : kind === 'sql' || kind === 'entity' ? ['[(', ')]'] : kind === 'external' ? ['{{', '}}'] : ['[', ']']

/** The path of an API as a Mermaid flowchart, for a document or a pull request. `remark` is the second line of a node. */
export function toMermaid(flow: Flow, remark: (n: FlowNode) => string): string {
  const ids = new Map(flow.nodes.map((n, i) => [n.id, `n${i}`]))
  const lines = ['flowchart LR']
  for (const n of flow.nodes) {
    const [open, close] = shapeOf(n)
    const second = remark(n)
    lines.push(`  ${ids.get(n.id)}${open}"${escape(n.label)}${second ? `<br/>${escape(second)}` : ''}"${close}`)
  }
  for (const e of flow.edges) {
    const [from, to] = [ids.get(e.from), ids.get(e.to)]
    if (from && to) lines.push(`  ${from} ${e.uncertain || e.io ? '-.->' : e.source ? '==>' : '-->'} ${to}`)
  }
  return `${lines.join('\n')}\n`
}
