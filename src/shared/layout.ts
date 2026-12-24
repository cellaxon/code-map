/** Where the details of the map are, and how large. */
export interface Layout {
  dock: 'right' | 'bottom'
  closed: boolean
  /** In pixels, once the user has dragged the edge; a size for each place. */
  width?: number
  height?: number
}

/** The smallest useful sizes. The largest is a share of the page, see style.css. */
export const MIN_SIZE = { width: 200, height: 100 }

const size = (value: unknown, min: number): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? Math.max(min, Math.round(value)) : undefined)

/** A layout from storage or from the page, which may hold anything. */
export function toLayout(value: unknown): Layout {
  const { dock, closed, width, height } = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>
  const w = size(width, MIN_SIZE.width)
  const h = size(height, MIN_SIZE.height)
  return { dock: dock === 'bottom' ? 'bottom' : 'right', closed: closed === true, ...(w ? { width: w } : {}), ...(h ? { height: h } : {}) }
}
