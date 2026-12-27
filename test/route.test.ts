import { expect, it } from 'vitest'
import { around, besides } from '../src/webview/route'

const SIZE = { along: 44, across: 204 }
/** A place by row and column; rows are 84 apart, columns 216. */
const at = (row: number, column: number) => ({ along: row * 84, across: column * 216 })

it('leaves a connection alone that crosses nothing', () => {
  expect(around(at(0, 0), at(1, 2), [at(0, 1), at(1, 0), at(1, 1)], SIZE)).toBeUndefined()
  expect(around(at(0, 0), at(3, 1), [at(2, 0), at(1, 1)], SIZE)).toBeUndefined()
  // Back to an earlier step: there is no row to turn in.
  expect(around(at(3, 0), at(0, 0), [at(1, 0)], SIZE)).toBeUndefined()
})

it('turns between other rows when it would run behind a step', () => {
  // Straight down there is a step in the way, but not above the target.
  expect(around(at(0, 0), at(3, 1), [at(1, 0), at(2, 0)], SIZE)).toEqual([{ along: 42, across: 0 }, { along: 42, across: 216 }])
  // Halfway to the second row is the middle of the first one.
  expect(around(at(0, 0), at(2, 2), [at(1, 1), at(1, 2)], SIZE)).toEqual([{ along: 126, across: 0 }, { along: 126, across: 432 }])
})

it('passes beside the steps when both columns are taken', () => {
  expect(around(at(0, 0), at(3, 0), [at(1, 0), at(2, 0), at(1, 1)], SIZE)).toEqual([
    { along: 42, across: 0 }, { along: 42, across: -108 }, { along: 210, across: -108 }, { along: 210, across: 0 },
  ])
})

it('tells the corners in the terms of Cytoscape', () => {
  expect(besides({ x: 0, y: 0 }, { x: 0, y: 100 }, [{ x: 30, y: 25 }, { x: -30, y: 50 }])).toEqual({ weights: [0.25, 0.5], distances: [-30, 30] })
})
