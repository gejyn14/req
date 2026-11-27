import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '../api/http'
import { useSearch } from './useSearch'

const none = { items: [], comments: [] }

describe('useSearch', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('waits 200ms after the last keystroke, then asks once', async () => {
    const get = vi.spyOn(api, 'get').mockResolvedValue(none)
    const { rerender } = renderHook(({ q }) => useSearch(7, q, { types: ['SCREEN'], limit: 50, comments: false }), { initialProps: { q: '화' } })
    await act(() => vi.advanceTimersByTimeAsync(150))
    rerender({ q: '화면' })
    await act(() => vi.advanceTimersByTimeAsync(150))
    expect(get).not.toHaveBeenCalled()
    await act(() => vi.advanceTimersByTimeAsync(60))
    expect(get).toHaveBeenCalledTimes(1)
    expect(get).toHaveBeenCalledWith('/api/projects/7/search?q=%ED%99%94%EB%A9%B4&types=SCREEN&limit=50&comments=false')
  })

  it('does not ask for a blank query or when disabled, and gives no result then', async () => {
    const get = vi.spyOn(api, 'get').mockResolvedValue(none)
    const blank = renderHook(() => useSearch(7, '   '))
    const off = renderHook(() => useSearch(7, '화면', { enabled: false }))
    await act(() => vi.advanceTimersByTimeAsync(500))
    expect(get).not.toHaveBeenCalled()
    expect(blank.result.current.result).toBeNull()
    expect(off.result.current.result).toBeNull()
  })

  it('keeps only the answer to the latest query', async () => {
    let first!: (v: unknown) => void
    vi.spyOn(api, 'get').mockImplementationOnce(() => new Promise((r) => (first = r))).mockResolvedValueOnce({ items: [{ item: { id: 2 } }], comments: [] })
    const { result, rerender } = renderHook(({ q }) => useSearch(7, q), { initialProps: { q: '가나' } })
    await act(() => vi.advanceTimersByTimeAsync(210))
    rerender({ q: '가나다' })
    await act(() => vi.advanceTimersByTimeAsync(210))
    await act(async () => first({ items: [{ item: { id: 1 } }], comments: [] }))
    expect(result.current.result?.items.map((h) => h.item.id)).toEqual([2])
  })

  it('reports a failed search in Korean', async () => {
    vi.spyOn(api, 'get').mockRejectedValue(new Error('x'))
    const { result } = renderHook(() => useSearch(7, '화면'))
    await act(() => vi.advanceTimersByTimeAsync(210))
    expect(result.current.error).toBe('검색하지 못했습니다. 잠시 뒤 다시 해 보세요.')
  })
})
