import { afterEach, describe, expect, it } from 'vitest'
import { localDay } from '../src/shared/dates'

describe('the date shown for a saved time', () => {
  const zone = process.env['TZ']
  afterEach(() => {
    if (zone === undefined) delete process.env['TZ']
    else process.env['TZ'] = zone
  })

  it.each([
    ['Asia/Seoul', '2026-12-27T15:30:00Z', '2026-12-28'],
    ['Asia/Seoul', '2026-12-31T15:00:00Z', '2027-01-01'],
    ['America/Los_Angeles', '2026-03-01T07:59:00Z', '2026-02-28'],
    ['UTC', '2026-01-05T00:00:00Z', '2026-01-05'],
  ])('is the day of the reader in %s for %s', (tz, saved, day) => {
    process.env['TZ'] = tz
    expect(localDay(saved)).toBe(day)
  })

  it.each(['2026-01-05', '', 'last week', '2026-13-45T99:00:00Z'])('leaves "%s" as it is', (saved) => {
    process.env['TZ'] = 'America/Los_Angeles'
    expect(localDay(saved)).toBe(saved)
  })
})
