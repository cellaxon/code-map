import { expect, it } from 'vitest'
import type { Layout } from '../src/shared/layout'
import { besideCorner, scaleTo, sizeOn, toMap, type Box } from '../src/webview/overview'

const layout: Layout = { dock: 'right', closed: false }

it('puts the whole path into the middle, and finds the place under the pointer', () => {
  const s = scaleTo({ x1: -100, y1: 0, x2: 1900, y2: 500 }, 216, 116)
  expect(s.factor).toBeCloseTo(0.1)
  expect(toMap({ x: 108, y: 58 }, s)).toEqual({ x: 900, y: 250 })
  const corner = toMap({ x: 8, y: 33 }, s)
  expect(corner.x).toBeCloseTo(-100)
  expect(corner.y).toBeCloseTo(0)
})

it('does not blow up a short path', () => {
  expect(scaleTo({ x1: 0, y1: 0, x2: 204, y2: 44 }, 400, 300).factor).toBe(0.2)
  expect(scaleTo({ x1: 5, y1: 5, x2: 5, y2: 5 }, 10, 10).factor).toBeGreaterThan(0)
})

it('never takes more than its share of the map', () => {
  const stage = { width: 1000, height: 800 }
  expect(sizeOn(stage, layout)).toEqual({ width: 210, height: 140 })
  expect(sizeOn(stage, { ...layout, mapWidth: 900, mapHeight: 300 })).toEqual({ width: 450, height: 300 })
  // Beside an open file, and above the details.
  expect(sizeOn({ width: 340, height: 750 }, layout)).toEqual({ width: 153, height: 140 })
  expect(sizeOn({ width: 700, height: 260 }, layout)).toEqual({ width: 210, height: 117 })
  expect(sizeOn({ width: 700, height: 200 }, layout)).toBeUndefined()
  expect(sizeOn({ width: 200, height: 800 }, layout)).toBeUndefined()
  expect(sizeOn(stage, { ...layout, mapHidden: true })).toBeUndefined()
})

const corner = { width: 220, height: 190 }
const around = (nodes: Box[]): Box => ({ x1: Math.min(...nodes.map((n) => n.x1)), y1: Math.min(...nodes.map((n) => n.y1)), x2: Math.max(...nodes.map((n) => n.x2)), y2: Math.max(...nodes.map((n) => n.y2)) })
const node = (x: number, y: number): Box => ({ x1: x, y1: y, x2: x + 200, y2: y + 44 })
/** Whether the path is in sight with its margin, and which nodes the corner covers. */
const seen = (nodes: Box[], stage: { width: number; height: number }) => {
  const v = besideCorner(around(nodes), nodes, stage, corner, 24)
  const placed = nodes.map((n) => ({ x1: n.x1 * v.zoom + v.x, y1: n.y1 * v.zoom + v.y, x2: n.x2 * v.zoom + v.x, y2: n.y2 * v.zoom + v.y }))
  const all = around(placed)
  return { zoom: v.zoom, inSight: all.x1 > 23 && all.y1 > 23 && all.x2 < stage.width - 23 && all.y2 < stage.height - 23, covered: placed.filter((n) => n.x2 > stage.width - corner.width + 1 && n.y2 > stage.height - corner.height + 1).length }
}

it('leaves a path in the middle that the minimap does not reach', () => {
  const nodes = [node(0, 0), node(300, 0)]
  expect(besideCorner(around(nodes), nodes, { width: 1200, height: 800 }, corner, 24)).toEqual({ zoom: 1, x: 350, y: 378 })
  expect(besideCorner(around(nodes), nodes, { width: 1200, height: 800 }, undefined, 24)).toEqual({ zoom: 1, x: 350, y: 378 })
})

it('moves a path away from the minimap without making it smaller, when there is room', () => {
  const tall = [node(0, 0), node(0, 200), node(0, 400)]
  expect(seen(tall, { width: 560, height: 500 })).toEqual({ zoom: 1, inSight: true, covered: 0 })
  const wide = [node(0, 0), node(300, 0), node(600, 0)]
  expect(seen(wide, { width: 860, height: 300 })).toEqual({ zoom: 1, inSight: true, covered: 0 })
})

it('makes a path that fills the map smaller, so that all of it is in sight beside the minimap', () => {
  // Rows of nodes, the last of them short of the lower right corner.
  const rows = [node(320, 0), node(320, 84), node(0, 168), node(214, 168), node(428, 168), node(642, 168), node(856, 168), node(0, 252), node(856, 252), node(642, 336)]
  for (const stage of [{ width: 1240, height: 480 }, { width: 620, height: 510 }, { width: 340, height: 750 }, { width: 1240, height: 250 }]) {
    const r = seen(rows, stage)
    expect(r).toMatchObject({ inSight: true, covered: 0 })
    expect(r.zoom).toBeGreaterThan(0)
    expect(r.zoom).toBeLessThan(1)
  }
  // No smaller than it has to be.
  expect(seen(rows, { width: 1240, height: 480 }).zoom).toBeGreaterThan(0.9)
})
