import { expect, it } from 'vitest'
import type { Layout } from '../src/shared/layout'
import { scaleTo, sizeOn, toMap } from '../src/webview/overview'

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
