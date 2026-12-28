import { expect, it } from 'vitest'
import type { Flow, FlowEdge, FlowNode, NodeKind } from '../src/core/types'
import { Folding } from '../src/webview/folding'

const node = (id: string, kind: NodeKind = 'service', more: Partial<FlowNode> = {}): FlowNode => ({ id, kind, label: id, file: 'A.java', line: 1, depth: 0, ...more })
const calls = (...pairs: string[]): FlowEdge[] => pairs.map((p) => ({ from: p[0] ?? '', to: p[1] ?? '' }))
const shown = (f: Folding): string => f.shown().nodes.map((n) => n.id).join('')

/** e → c → a → x → y and c → b → x; x is an SQL statement's mapper, z only behind b. In and out go the types i and o. */
const flow: Flow = {
  nodes: [node('e', 'endpoint'), node('c', 'controller'), node('a'), node('b'), node('x', 'mapper'), node('y', 'sql', { op: 'write' }), node('z', 'external', { uncertain: true }), node('i', 'dto'), node('o', 'dto')],
  edges: [...calls('ec', 'ca', 'cb', 'ax', 'bx', 'xy', 'bz'), { from: 'i', to: 'c', io: 'request' }, { from: 'c', to: 'o', io: 'response' }],
}

it('hides what only a folded step leads to', () => {
  const f = new Folding(flow)
  expect(f.shown()).toBe(flow)
  f.toggle('b')
  // The mapper is still called by a.
  expect(shown(f)).toBe('ecabxyio')
  expect(f.shown().edges.some((e) => e.from === 'b')).toBe(false)
  f.toggle('a')
  expect(shown(f)).toBe('ecabio')
  f.toggle('b')
  expect(shown(f)).toBe('ecabxyzio')
  f.toggle('a')
  expect(f.shown()).toBe(flow)
})

it('keeps the types that go in and out of a folded handler', () => {
  const f = new Folding(flow)
  f.toggle('c')
  expect(shown(f)).toBe('ecio')
})

it('counts all that follows, also what is shown elsewhere', () => {
  const f = new Folding(flow)
  expect(f.beyond('b')).toEqual({ steps: 3, data: 1, writes: 1, external: 1, uncertain: 1 })
  expect(f.beyond('x')).toEqual({ steps: 1, data: 1, writes: 1, external: 0, uncertain: 0 })
})

it('folds only steps that lead on', () => {
  const f = new Folding({ nodes: [node('e', 'endpoint'), node('c'), node('s')], edges: calls('ec', 'cc', 'cs') }, new Set(['e', 's', 'gone']))
  expect([...f.folded]).toEqual([])
  expect(['e', 'c', 's'].filter((id) => f.canFold(id))).toEqual(['c'])
  expect(new Folding({ nodes: [node('e', 'endpoint'), node('c')], edges: calls('ec', 'cc') }).canFold('c')).toBe(false)
})

it('opens a large path as far as there is room, and always its first step', () => {
  const f = new Folding(flow)
  f.open(0)
  expect(shown(f)).toBe('ecabio')
  // One level at a time, also where nothing had been shown yet.
  f.toggle('a')
  expect(shown(f)).toBe('ecabxio')
  f.open(5)
  expect(shown(f)).toBe('ecabxio')
  f.open(9)
  expect(f.shown()).toBe(flow)
})

it('unfolds the way to a step, and no more', () => {
  const f = new Folding(flow)
  f.open(0)
  expect(f.reveal('a')).toBe(false)
  expect(f.reveal('y')).toBe(true)
  expect(shown(f)).toBe('ecabxyio')
  expect([...f.folded]).toEqual(['b'])
  expect(f.reveal('nothing')).toBe(false)
})

it('tells which folded step hides something', () => {
  const f = new Folding(flow)
  f.toggle('b')
  expect(f.hides('b', new Set(['z']))).toBe(true)
  // Shown behind a.
  expect(f.hides('b', new Set(['y']))).toBe(false)
  expect(f.hides('a', new Set(['y']))).toBe(false)
})

it('comes to an end where calls go round in a circle', () => {
  const f = new Folding({ nodes: [node('e', 'endpoint'), node('c'), node('a'), node('b')], edges: calls('ec', 'ca', 'ab', 'bc') })
  expect(f.beyond('a').steps).toBe(2)
  f.toggle('a')
  expect(shown(f)).toBe('eca')
  f.toggle('b')
  expect(f.reveal('b')).toBe(true)
  expect(shown(f)).toBe('ecab')
})
