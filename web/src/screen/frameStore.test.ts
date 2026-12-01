import { beforeEach, describe, expect, it, vi } from 'vitest'
import { TOTAL_LIMIT, frameName, keepFrameStore } from './frameStore'

describe('a screen frame storage', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.useRealTimers()
  })

  it('opens the frame with what the frame sent before', () => {
    expect(frameName(7)).toBe('')
    keepFrameStore(7, JSON.stringify({ codes: '[1,2]', theme: 'dark' }))
    expect(frameName(7)).toBe('req-store:' + JSON.stringify({ l: { codes: '[1,2]', theme: 'dark' } }))
    expect(frameName(8)).toBe('')
  })

  it('keeps nothing that is not a storage', () => {
    keepFrameStore(7, { codes: '1' })
    keepFrameStore(7, '[1]')
    keepFrameStore(7, JSON.stringify({ n: 1 }))
    keepFrameStore(7, 'not json')
    expect(frameName(7)).toBe('')
  })

  it('makes room by dropping the screens saved longest ago', () => {
    const big = 'x'.repeat(TOTAL_LIMIT / 4)
    vi.useFakeTimers()
    for (const id of [1, 2, 3]) {
      vi.setSystemTime(id * 1000)
      keepFrameStore(id, JSON.stringify({ big }))
    }
    vi.setSystemTime(4000)
    keepFrameStore(4, JSON.stringify({ big }))
    expect(frameName(1)).toBe('')
    expect(frameName(2)).not.toBe('')
    expect(frameName(4)).not.toBe('')
  })
})
