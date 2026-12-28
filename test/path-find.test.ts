import { expect, it } from 'vitest'
import type { FlowNode } from '../src/core/types'
import { findSteps } from '../src/webview/find-steps'

const node = (id: string, depth: number, more: Partial<FlowNode> = {}): FlowNode => ({ id, kind: 'service', label: id, file: 'src/shop/Other.java', line: 1, depth, ...more })
const nodes = [
  node('OrderMapper.insert', 3, { sub: 'com.shop.order' }),
  node('<insert id="insertOrder">', 4, { kind: 'sql', file: 'mapper/OrderMapper.xml', tables: [{ id: 'table:orders', name: 'orders', op: 'write' }] }),
  node('OrderService.place', 2),
]
const find = (text: string): string[] => findSteps(nodes, text).map((n) => n.id)

it('finds steps by name, table, package and file, the closest first', () => {
  expect(find('order')).toEqual(['OrderService.place', 'OrderMapper.insert', '<insert id="insertOrder">'])
  expect(find('ORDERS')).toEqual(['OrderService.place', '<insert id="insertOrder">'])
  expect(find('com.shop')).toEqual(['OrderMapper.insert'])
  expect(find('ordermapper.xml')).toEqual(['<insert id="insertOrder">'])
})

it('wants every word, and nothing for none', () => {
  expect(find('insert  mapper')).toEqual(['OrderMapper.insert', '<insert id="insertOrder">'])
  expect(find('insert place')).toEqual([])
  expect(find('   ')).toEqual([])
  // Not every step has the folder in common that is not shown.
  expect(find('src/shop')).toEqual([])
})
