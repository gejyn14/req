import { renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from '../api/http'
import { useUsedChanges } from './usedChanges'

describe('useUsedChanges', () => {
  afterEach(() => vi.restoreAllMocks())

  it('reads the newest 설계 확정 by default and the 기준선 a compare picked, and nothing for another list', async () => {
    const get = vi.spyOn(api, 'get').mockImplementation(async (path: string) => ({ baseline: null, counts: path.endsWith('?against=9') ? { 7: 1 } : { 7: 2, 8: 1 } }))
    const { result, rerender } = renderHook(({ on, against }: { on: boolean; against: number | null | undefined }) => useUsedChanges(3, on, against),
      { initialProps: { on: true, against: undefined as number | null | undefined } })
    await waitFor(() => expect(result.current.get(7)).toBe(2))
    expect(get).toHaveBeenLastCalledWith('/api/projects/3/baselines/used-changes')
    expect(result.current.get(8)).toBe(1)

    rerender({ on: true, against: 9 })
    expect(result.current.size, 'not the counts of the point before').toBe(0)
    await waitFor(() => expect(result.current.get(7)).toBe(1))
    expect(get).toHaveBeenLastCalledWith('/api/projects/3/baselines/used-changes?against=9')

    get.mockClear()
    rerender({ on: false, against: undefined })
    expect(result.current.size).toBe(0)
    expect(get).not.toHaveBeenCalled()
  })
})
