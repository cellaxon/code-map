import type { EndpointInfo } from '../core/types'

export interface EndpointGroup {
  /** What the paths have in common, or the type of other entry points. */
  name: string
  items: { endpoint: EndpointInfo; rest: string }[]
}

/** Up to this many are easy to scan without groups. */
const FLAT = 25
const LARGE = 30

/** Groups endpoints by the beginning of their path; a large group is divided by the next part of the path. */
export function groupEndpoints(endpoints: EndpointInfo[]): EndpointGroup[] {
  if (endpoints.length <= FLAT) return endpoints.length ? [{ name: '', items: endpoints.map((endpoint) => ({ endpoint, rest: endpoint.path })) }] : []
  const divide = (items: EndpointInfo[], depth: number): EndpointGroup[] => {
    const groups = new Map<string, EndpointInfo[]>()
    for (const e of items) {
      const name = e.path.startsWith('/') ? `/${e.path.split('/').slice(1, depth + 1).join('/')}` : e.http
      const group = groups.get(name)
      if (group) group.push(e)
      else groups.set(name, [e])
    }
    return [...groups].flatMap(([name, members]) => {
      const deeper = members.some((e) => e.path.startsWith(`${name}/`))
      if (members.length > LARGE && deeper) return divide(members, depth + 1)
      return [{ name, items: members.map((endpoint) => ({ endpoint, rest: endpoint.path.startsWith(name) ? endpoint.path.slice(name.length) || '/' : endpoint.path })) }]
    })
  }
  return divide(endpoints, 1).sort((a, b) => (a.name < b.name ? -1 : 1))
}
