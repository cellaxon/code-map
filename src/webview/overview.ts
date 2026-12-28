// The path in small: what the minimap shows, and how large. Without the page, so that it can be tested.
import type { Layout } from '../shared/layout'

export interface Point {
  x: number
  y: number
}
export interface Box {
  x1: number
  y1: number
  x2: number
  y2: number
}
/** The path in the coordinates of the map, as far as it matters in small. */
export interface Overview {
  nodes: { box: Box; color: string; /** Of what stands out: the selected, changed or found step. */ halo?: string; dim: boolean }[]
  lines: { from: Point; to: Point }[]
  /** Around all nodes. */
  box: Box
  /** What the map shows of it. */
  view: Box
  colors: { line: string; panel: string; view: string }
  /** The path goes from left to right. */
  across: boolean
}

export const PADDING = 8
/** A short path would fill the minimap with a few large boxes. */
const LARGEST_SCALE = 0.2
/** Of the space of the map, in each direction. */
const LARGEST_SHARE = 0.45
/** With less space the minimap would be too small to be of use. Beside an open file the map is often this narrow. */
const SMALLEST_STAGE = { width: 240, height: 240 }
const DEFAULT = { width: 210, height: 140 }

export interface Scale {
  factor: number
  /** Where the origin of the map is in the minimap. */
  x: number
  y: number
}

/** Puts a box into the middle of a smaller space. */
export function scaleTo(box: Box, width: number, height: number): Scale {
  const [w, tall] = [Math.max(1, box.x2 - box.x1), Math.max(1, box.y2 - box.y1)]
  const factor = Math.min(LARGEST_SCALE, Math.max(1, width - 2 * PADDING) / w, Math.max(1, height - 2 * PADDING) / tall)
  return { factor, x: width / 2 - ((box.x1 + box.x2) / 2) * factor, y: height / 2 - ((box.y1 + box.y2) / 2) * factor }
}
export const toMap = (p: Point, s: Scale): Point => ({ x: (p.x - s.x) / s.factor, y: (p.y - s.y) / s.factor })
export const toSmall = (p: Point, s: Scale): Point => ({ x: p.x * s.factor + s.x, y: p.y * s.factor + s.y })

/** The size on a map of this size, or nothing when there is no room or the user does not want it. */
export function sizeOn(stage: { width: number; height: number }, layout: Layout): { width: number; height: number } | undefined {
  if (layout.mapHidden || stage.width < SMALLEST_STAGE.width || stage.height < SMALLEST_STAGE.height) return undefined
  const limit = (wanted: number, space: number): number => Math.round(Math.min(wanted, space * LARGEST_SHARE))
  return { width: limit(layout.mapWidth ?? DEFAULT.width, stage.width), height: limit(layout.mapHeight ?? DEFAULT.height, stage.height) }
}
