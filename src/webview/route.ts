// The way of a connection around the steps it does not belong to. Drawn behind one, it would look as if it started there.

/** Along the direction of the path, and across it. */
export interface Place {
  along: number
  across: number
}
export interface Size {
  along: number
  across: number
}
/** Between a line and a step it passes: the middle of what the layout leaves between two steps. */
const SPACE = 6

/**
 * The corners of a connection between two steps when the direct way, which turns once halfway, would cross another
 * step. Nothing when the direct way is free, or when there is no better one.
 */
export function around(from: Place, to: Place, others: readonly Place[], size: Size): Place[] | undefined {
  const half = { along: size.along / 2, across: size.across / 2 }
  const between = others.filter((o) => o.along + half.along > from.along + half.along && o.along - half.along < to.along - half.along)
  if (to.along <= from.along || !between.length) return undefined
  const crosses = (a: Place, b: Place): boolean =>
    between.some(
      (o) =>
        Math.min(a.along, b.along) < o.along + half.along &&
        Math.max(a.along, b.along) > o.along - half.along &&
        Math.min(a.across, b.across) < o.across + half.across &&
        Math.max(a.across, b.across) > o.across - half.across,
    )
  const isFree = (corners: Place[]): boolean => {
    const points = [from, ...corners, to]
    return points.every((p, i) => !i || !crosses(points[i - 1] ?? p, p))
  }
  const turn = (along: number): Place[] => [{ along, across: from.across }, { along, across: to.across }]
  if (isFree(turn((from.along + to.along) / 2))) return undefined

  // The steps stand in rows. A line turns between two of them.
  const rows = [...new Set([from.along, ...between.map((o) => o.along), to.along])].toSorted((a, b) => a - b)
  const gaps = rows.slice(1).map((row, i) => (row + (rows[i] ?? row)) / 2)
  const once = gaps.map(turn).find(isFree)
  if (once) return once
  const [first, last] = [gaps[0], gaps.at(-1)]
  if (first === undefined || last === undefined) return undefined
  const detour = (across: number): number => Math.abs(from.across - across) + Math.abs(to.across - across)
  return between
    .flatMap((o) => [o.across - half.across - SPACE, o.across + half.across + SPACE])
    .toSorted((a, b) => detour(a) - detour(b))
    .map((across) => [{ along: first, across: from.across }, { along: first, across }, { along: last, across }, { along: last, across: to.across }])
    .find(isFree)
}

/** The corners as Cytoscape wants them: how far along the straight line between the two steps, and how far beside it. */
export function besides(from: { x: number; y: number }, to: { x: number; y: number }, corners: readonly { x: number; y: number }[]): { weights: number[]; distances: number[] } {
  const [dx, dy] = [to.x - from.x, to.y - from.y]
  const length = Math.hypot(dx, dy)
  return {
    weights: corners.map((c) => ((c.x - from.x) * dx + (c.y - from.y) * dy) / length ** 2),
    distances: corners.map((c) => ((c.y - from.y) * dx - (c.x - from.x) * dy) / length),
  }
}
