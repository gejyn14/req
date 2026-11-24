import { describe, expect, it } from 'vitest'
import { fromSeoulLocal, seoulText, toSeoulLocal } from './time'

describe('time in Asia/Seoul', () => {
  it('shows a stored UTC instant as yyyy-MM-dd HH:mm in Seoul', () => {
    expect(seoulText('2026-11-24T15:30:00Z')).toBe('2026-11-25 00:30')
    expect(seoulText('nope')).toBe('')
  })

  it('reads a datetime-local value as Seoul time, and writes one back', () => {
    expect(fromSeoulLocal('2026-11-25T00:30')).toBe('2026-11-24T15:30:00.000Z')
    expect(fromSeoulLocal('')).toBeNull()
    expect(toSeoulLocal(new Date('2026-11-24T15:30:00Z'))).toBe('2026-11-25T00:30')
  })
})
