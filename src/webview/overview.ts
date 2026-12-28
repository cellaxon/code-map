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

const inside = (from: number, to: number, space: number): number => (space - (from + to)) / 2

/**
 * The zoom and place at which the whole path is shown and nothing over the lower right corner covers a node.
 * It stays in the middle if it can, else it moves to the left or up, and gets smaller only if that is not enough.
 */
export function besideCorner(all: Box, nodes: Box[], stage: { width: number; height: number }, corner: { width: number; height: number } | undefined, margin: number): { zoom: number; x: number; y: number } {
  const room = (space: number): number => Math.max(1, space - 2 * margin)
  const fits = Math.min(1, room(stage.width) / Math.max(1, all.x2 - all.x1), room(stage.height) / Math.max(1, all.y2 - all.y1))
  const middle = (zoom: number): { zoom: number; x: number; y: number } => ({ zoom, x: inside(all.x1 * zoom, all.x2 * zoom, stage.width), y: inside(all.y1 * zoom, all.y2 * zoom, stage.height) })
  if (!corner) return middle(fits)
  const [left, top] = [stage.width - corner.width, stage.height - corner.height]
  // At the upper left as many nodes as possible are free. Each has to end left of the corner or above it.
  const zoom = Math.min(fits, ...nodes.map((n) => Math.max(Math.max(1, left - margin) / Math.max(1, n.x2 - all.x1), Math.max(1, top - margin) / Math.max(1, n.y2 - all.y1))))
  const at = middle(zoom)
  const isFree = (x: number, y: number): boolean => nodes.every((n) => n.x2 * zoom + x <= left + 0.5 || n.y2 * zoom + y <= top + 0.5)
  const [x, y] = [margin - all.x1 * zoom, margin - all.y1 * zoom]
  const move = (toX: number, toY: number): { zoom: number; x: number; y: number } | undefined => {
    if (!isFree(toX, toY)) return undefined
    if (isFree(at.x, at.y)) return at
    // Only as far as it takes.
    let [no, yes] = [0, 1]
    for (let i = 0; i < 20; i++) {
      const part = (no + yes) / 2
      if (isFree(at.x + (toX - at.x) * part, at.y + (toY - at.y) * part)) yes = part
      else no = part
    }
    return { zoom, x: at.x + (toX - at.x) * yes, y: at.y + (toY - at.y) * yes }
  }
  const ways = [move(x, at.y), move(at.x, y)].filter((v) => v !== undefined)
  const far = (v: { x: number; y: number }): number => Math.abs(v.x - at.x) + Math.abs(v.y - at.y)
  return ways.toSorted((a, b) => far(a) - far(b))[0] ?? move(x, y) ?? { zoom, x, y }
}

/** The size on a map of this size, or nothing when there is no room or the user does not want it. */
export function sizeOn(stage: { width: number; height: number }, layout: Layout): { width: number; height: number } | undefined {
  if (layout.mapHidden || stage.width < SMALLEST_STAGE.width || stage.height < SMALLEST_STAGE.height) return undefined
  const limit = (wanted: number, space: number): number => Math.round(Math.min(wanted, space * LARGEST_SHARE))
  return { width: limit(layout.mapWidth ?? DEFAULT.width, stage.width), height: limit(layout.mapHeight ?? DEFAULT.height, stage.height) }
}
