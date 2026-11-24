import { act, renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { addPins, NO_PINS, remapPin, resolvePins, usePins } from './pins'
import { FakeGridStore } from './testing'

describe('pins', () => {
  it('a create acked turns its temp id, and the ids of rows created after it, into the real one', () => {
    const p = addPins(NO_PINS, [{ id: -1, afterId: 7 }, { id: -2, afterId: -1 }])
    expect([...remapPin(p, -1, 50)]).toEqual([[50, 7], [-2, 50]])
  })

  it('a create refused goes, and rows created after it take its place', () => {
    const p = addPins(NO_PINS, [{ id: -1, afterId: 7 }, { id: -2, afterId: -1 }])
    expect([...remapPin(p, -1, null)]).toEqual([[-2, 7]])
  })

  it('resolvePins follows acked temps at once and keeps the same map when there is nothing to follow', () => {
    const p = addPins(NO_PINS, [{ id: -1, afterId: 7 }])
    expect(resolvePins(p, () => null)).toBe(p)
    expect([...resolvePins(p, (id) => (id === -1 ? 50 : null))]).toEqual([[50, 7]])
  })

  it('usePins holds the rows created until the view changes, and follows their ids', () => {
    const store = new FakeGridStore([])
    const sort1: unknown[] = []
    const { result, rerender } = renderHook(({ key }) => usePins(store, key), { initialProps: { key: [sort1, null] as unknown[] } })
    act(() => result.current.pin([{ id: -1, afterId: 3 }]))
    expect([...result.current.pins]).toEqual([[-1, 3]])
    act(() => store.mapTemp(-1, 50))
    expect([...result.current.pins]).toEqual([[50, 3]])
    rerender({ key: [sort1, null] }) // the same view
    expect(result.current.pins.size).toBe(1)
    rerender({ key: [[], null] }) // another sort: the pins go
    expect(result.current.pins.size).toBe(0)
    act(() => result.current.pin([{ id: -2, afterId: 50 }]))
    expect([...result.current.pins]).toEqual([[-2, 50]])
  })
})
