import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { homeApi } from './api'
import { SEEN_AFTER_MS, useSeenAndPinned } from './useSeen'

function mocks() {
  const seen = vi.spyOn(homeApi, 'seen').mockResolvedValue({ pinned: false })
  const pinned = vi.spyOn(homeApi, 'pinned').mockResolvedValue({ pinned: true })
  return { seen, pinned }
}

const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms))

describe('useSeenAndPinned', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('in the drawer, records an item only once it stayed open 1.5 s: stepping through rows records the row stopped on', async () => {
    const { seen, pinned } = mocks()
    const h = renderHook(({ id }) => useSeenAndPinned(id, true), { initialProps: { id: 1 } })
    expect(pinned).toHaveBeenCalledWith(1)
    await wait(400)
    h.rerender({ id: 2 })
    await wait(SEEN_AFTER_MS - 1)
    h.rerender({ id: 3 })
    await wait(SEEN_AFTER_MS - 1)
    expect(seen).not.toHaveBeenCalled()
    await wait(1)
    expect(seen.mock.calls).toEqual([[3]])
    expect(h.result.current[0]).toBe(true)

    h.unmount()
    await wait(SEEN_AFTER_MS * 2)
    expect(seen).toHaveBeenCalledTimes(1)
  })

  it('opened directly (its page, from the route or the search), records it at once', async () => {
    const { seen, pinned } = mocks()
    const h = renderHook(() => useSeenAndPinned(7, false))
    expect(seen.mock.calls).toEqual([[7]])
    expect(pinned).not.toHaveBeenCalled()
    await wait(0)
    expect(h.result.current[0]).toBe(false)
  })

  it('400 users stepping through 20 rows each and stopping on 2 of them write 800 times, not 8,000', async () => {
    const { seen } = mocks()
    let opens = 0
    for (let u = 0; u < 400; u++) {
      const h = renderHook(({ id }) => useSeenAndPinned(id, true), { initialProps: { id: u * 100 } })
      opens++
      for (let r = 1; r < 20; r++) {
        await wait(r === 7 ? 2000 : 150 + ((u * 7 + r * 13) % 400))
        h.rerender({ id: u * 100 + r })
        opens++
      }
      await wait(2000)
      h.unmount()
    }
    expect(opens).toBe(8000)
    expect(seen).toHaveBeenCalledTimes(800)
  }, 60_000)
})
