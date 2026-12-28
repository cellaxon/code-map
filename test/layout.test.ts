import { expect, test } from 'vitest'
import { MIN_MAP, MIN_SIZE, toLayout } from '../src/shared/layout'
import { pageHtml } from '../src/shared/page'

test('a stored layout is taken over only where it makes sense', () => {
  expect(toLayout(undefined)).toEqual({ dock: 'right', closed: false })
  expect(toLayout({ dock: 'bottom', closed: true })).toEqual({ dock: 'bottom', closed: true })
  expect(toLayout({ dock: 'left', closed: 'yes', width: '400', height: NaN })).toEqual({ dock: 'right', closed: false })
  expect(toLayout({ width: 412.6, height: 3 })).toEqual({ dock: 'right', closed: false, width: 413, height: MIN_SIZE.height })
  expect(toLayout({ mapWidth: 300.2, mapHeight: 5, mapHidden: true })).toEqual({ dock: 'right', closed: false, mapWidth: 300, mapHeight: MIN_MAP.height, mapHidden: true })
  expect(toLayout({ mapWidth: null, mapHidden: 'yes' })).toEqual({ dock: 'right', closed: false })
})

test('the page gets the layout and its folder back as they were', () => {
  const layout = toLayout({ dock: 'bottom', width: 500, height: 240 })
  const html = pageHtml({ scriptSrc: '', styleSrc: '', connectSrc: '', scriptUri: '', styleUri: '', nonce: '', locale: 'en', layout, folder: 'file:///a/"b"&\'c\'<d>' })
  const attribute = (name: string): string => (new RegExp(` data-${name}="([^"]*)"`).exec(html)?.[1] ?? '').replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&amp;/g, '&')
  expect(JSON.parse(attribute('layout'))).toEqual(layout)
  expect(attribute('folder')).toBe('file:///a/"b"&\'c\'<d>')
})
