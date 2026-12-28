import type { EdgeSingular, StylesheetJson } from 'cytoscape'
import type { NodeKind } from '../core/types'

export type Direction = 'LR' | 'TB'

/** Colour variable for each kind; related kinds share one. */
export const COLOR: Record<NodeKind, string> = {
  endpoint: '--endpoint',
  controller: '--controller',
  handler: '--controller',
  service: '--service',
  component: '--service',
  class: '--service',
  function: '--service',
  dao: '--data',
  mapper: '--data',
  repository: '--data',
  sql: '--sql',
  external: '--external',
  dto: '--dto',
  entity: '--dto',
  table: '--dto',
  unknown: '--unknown',
  type: '--dto',
  module: '--service',
  constant: '--service',
}
export const WIDTH = 204
export const HEIGHT = 44
export const FONT_SIZE = 12
/** Room for text beside the coloured strip. */
export const TEXT_X = 14
export const TEXT_WIDTH = WIDTH - TEXT_X - 8

/** Side of the button that folds what comes after a step. */
export const BUTTON = 16

/** How the map is drawn, in the colours of the theme. */
export function graphStyle(direction: Direction): StylesheetJson {
  const computed = getComputedStyle(document.body)
  const css = (name: string): string => computed.getPropertyValue(name).trim()
  const line = (color: string) => ({ 'line-color': css(color), 'target-arrow-color': css(color) })
  const button = (sign: string, y: number) => ({
    'background-image': `data:image/svg+xml;utf8,${encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" width="16" height="16"><circle cx="8" cy="8" r="7.3" fill="${css('--node')}" stroke="${css('--link')}"/><path d="${sign}" stroke="${css('--link')}" stroke-width="1.5" fill="none"/></svg>`,
    )}`,
    'background-width': BUTTON,
    'background-height': BUTTON,
    'background-position-x': WIDTH - BUTTON - 7,
    'background-position-y': y,
  })
  return [
    {
      selector: 'node',
      style: {
        shape: 'round-rectangle',
        width: WIDTH,
        height: HEIGHT,
        'corner-radius': 7,
        'border-width': 1,
        'border-color': css('--node-line'),
        label: 'data(text)',
        color: css('--text'),
        'font-size': FONT_SIZE,
        'font-family': computed.fontFamily || 'sans-serif',
        'text-wrap': 'wrap',
        'text-valign': 'center',
        // Labels to the right of a node start at its edge; moved back by its width they are aligned left inside it.
        'text-halign': 'right',
        'text-margin-x': TEXT_X - WIDTH,
        'text-justification': 'left',
        'line-height': 1.35,
        'min-zoomed-font-size': 6,
        'background-fill': 'linear-gradient',
        'background-gradient-direction': 'to-right',
        'background-gradient-stop-positions': '0 2.5 2.5 100',
      },
    },
    // The coloured strip at the left tells the kind.
    ...Object.entries(COLOR).map(([kind, color]) => ({ selector: `node[kind="${kind}"]`, style: { 'background-gradient-stop-colors': `${css(color)} ${css(color)} ${css('--node')} ${css('--node')}` } })),
    { selector: 'node[?uncertain]', style: { 'border-style': 'dashed', 'border-width': 1.5, 'border-color': css('--doubt') } },
    { selector: 'node[?added]', style: { 'border-width': 2, 'border-color': css('--accent') } },
    { selector: 'node[?stale]', style: { 'border-color': css('--doubt') } },
    // A halo: the border already tells other things.
    { selector: 'node[?changed]', style: { 'underlay-color': css('--changed'), 'underlay-opacity': 0.75, 'underlay-padding': 4, 'underlay-shape': 'round-rectangle' } },
    { selector: 'node[?near]', style: { 'underlay-color': css('--changed'), 'underlay-opacity': 0.3, 'underlay-padding': 4, 'underlay-shape': 'round-rectangle' } },
    // What was searched for, or uses the table that was picked; and what hides such a step.
    { selector: 'node[?hit]', style: { 'underlay-color': css('--accent'), 'underlay-opacity': 0.7, 'underlay-padding': 5, 'underlay-shape': 'round-rectangle' } },
    { selector: 'node[?hitAfter]', style: { 'underlay-color': css('--accent'), 'underlay-opacity': 0.28, 'underlay-padding': 5, 'underlay-shape': 'round-rectangle' } },
    // The button that folds and unfolds: always there when something is folded, or else under the pointer and when selected.
    // There it covers the end of the second line rather than the name.
    { selector: 'node[?folded]', style: button('M8 4.5v7M4.5 8h7', (HEIGHT - BUTTON) / 2) },
    { selector: 'node.over[?foldable][!folded], node:selected[?foldable][!folded]', style: button('M4.5 8h7', HEIGHT - BUTTON - 4) },
    { selector: 'node:selected', style: { 'border-width': 2.5, 'border-style': 'solid', 'border-color': css('--accent') } },
    { selector: 'node:active, edge:active', style: { 'overlay-opacity': 0 } },
    {
      selector: 'edge',
      style: {
        width: 1.3,
        ...line('--edge'),
        'target-arrow-shape': 'triangle',
        'arrow-scale': 0.8,
        'curve-style': 'taxi',
        'taxi-direction': direction === 'LR' ? 'horizontal' : 'vertical',
        'taxi-turn': '50%',
      },
    },
    {
      selector: 'edge[corners]',
      style: {
        'curve-style': 'segments',
        'edge-distances': 'node-position',
        'segment-weights': (e: EdgeSingular) => e.data('corners').weights,
        'segment-distances': (e: EdgeSingular) => e.data('corners').distances,
      },
    },
    {
      selector: 'edge[label != ""]',
      style: { label: 'data(label)', 'font-size': FONT_SIZE - 2, 'font-family': computed.fontFamily || 'sans-serif', color: css('--muted'), 'text-background-color': css('--bg'), 'text-background-opacity': 1, 'text-background-padding': '2px' },
    },
    { selector: 'edge[?uncertain]', style: { 'line-style': 'dashed', ...line('--doubt') } },
    { selector: 'edge[?io]', style: { 'line-style': 'dotted' } },
    { selector: 'edge[?added]', style: { width: 2.6, ...line('--accent') } },
    { selector: 'edge[?confirmed]', style: { width: 1.6 } },
    { selector: 'edge[?stale]', style: { 'line-style': 'dashed', ...line('--doubt') } },
    { selector: '.dim', style: { opacity: 0.22 } },
    // The underlay would show through a faded node, and these are what one looks for.
    { selector: 'node.dim[?changed], node.dim[?near], node.dim[?hit], node.dim[?hitAfter]', style: { opacity: 1 } },
  ] as StylesheetJson
}
