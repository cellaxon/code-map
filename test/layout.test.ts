import { expect, test } from 'vitest'
import { MIN_SIZE, toLayout } from '../src/shared/layout'
import { pageHtml } from '../src/shared/page'

test('a stored layout is taken over only where it makes sense', () => {
  expect(toLayout(undefined)).toEqual({ dock: 'right', closed: false })
  expect(toLayout({ dock: 'bottom', closed: true })).toEqual({ dock: 'bottom', closed: true })
  expect(toLayout({ dock: 'left', closed: 'yes', width: '400', height: NaN })).toEqual({ dock: 'right', closed: false })
  expect(toLayout({ width: 412.6, height: 3 })).toEqual({ dock: 'right', closed: false, width: 413, height: MIN_SIZE.height })
})

test('the page gets the layout back as it was', () => {
  const layout = toLayout({ dock: 'bottom', width: 500, height: 240 })
  const html = pageHtml({ scriptSrc: '', styleSrc: '', connectSrc: '', scriptUri: '', styleUri: '', nonce: '', locale: 'en', layout })
  expect(JSON.parse(/data-layout='([^']*)'/.exec(html)?.[1] ?? '')).toEqual(layout)
})
