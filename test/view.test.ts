import { expect, it } from 'vitest'
import type { EndpointInfo } from '../src/core/types'
import { groupEndpoints } from '../src/webview/groups'
import { analyzeAt, fixture } from './helpers/project'

const endpoint = (path: string, http = 'GET'): EndpointInfo => ({ id: path, http, path, pathLiteral: true, handler: 'A.b', file: 'A.java', line: 1, nodes: 1, writes: false, uncertain: false, data: false })
const paths = (prefix: string, count: number): EndpointInfo[] => Array.from({ length: count }, (_, i) => endpoint(`${prefix}/${i}`))
const sizes = (list: EndpointInfo[]) => groupEndpoints(list).map((g) => [g.name, g.items.length])

it('leaves a short list as it is', () => {
  expect(groupEndpoints([])).toEqual([])
  expect(groupEndpoints([endpoint('/a/1'), endpoint('/b')])).toMatchObject([{ name: '', items: [{ rest: '/a/1' }, { rest: '/b' }] }])
})

it('groups by path and divides groups that are too large', () => {
  const list = [...paths('/api/orders', 20), ...paths('/api/users', 20), endpoint('/api'), endpoint('/health'), endpoint('nightly job', 'SCHEDULE')]
  expect(sizes(list)).toEqual([['/api', 1], ['/api/orders', 20], ['/api/users', 20], ['/health', 1], ['SCHEDULE', 1]])
  const groups = groupEndpoints(list)
  expect(groups[0]?.items[0]?.rest).toBe('/')
  expect(groups[1]?.items[3]?.rest).toBe('/3')
  expect(groups.at(-1)?.items[0]?.rest).toBe('nightly job')
  // A group whose paths have no further part cannot be divided.
  expect(sizes(Array.from({ length: 40 }, () => endpoint('/same')))).toEqual([['/same', 40]])
})

it('finds code by name, best matches first', async () => {
  const a = await analyzeAt(fixture('basic'))
  const labels = a.find('ordermapper').items.map((x) => x.label)
  expect(labels[0]).toMatch(/^OrderMapper\./)
  expect(labels).toContain('<insert id="insertOrder">') // by its file, OrderMapper.xml
  expect(a.find('order', 1)).toMatchObject({ items: [{}], total: a.find('order').total })
  expect(a.find(' ')).toEqual({ items: [], total: 0 })
  for (const { id } of a.find('mapper').items) expect(a.reach(id).length).toBeGreaterThan(0)
})
