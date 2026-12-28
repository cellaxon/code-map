import type { FlowNode } from '../core/types'

/** The steps in which every word occurs: in the name, the tables, or the file or package. Those close to the endpoint come first. */
export function findSteps(nodes: readonly FlowNode[], text: string): FlowNode[] {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return []
  const found = nodes.filter((n) => {
    const file = n.file.slice(n.file.lastIndexOf('/') + 1)
    const all = [n.label, n.sub ?? '', file, ...(n.tables ?? []).map((x) => x.name)].join('\n').toLowerCase()
    return words.every((w) => all.includes(w))
  })
  return found.toSorted((a, b) => a.depth - b.depth)
}
