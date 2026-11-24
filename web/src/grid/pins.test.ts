import { act, renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { addPins, NO_PINS, remapPins, usePins } from './pins'
import { FakeGridStore } from './testing'

describe('pins', () => {
  const acked = (m: Record<number, number>) => (id: number) => m[id] ?? null

  it('a create acked turns its temp id, and the ids of rows created after it, into the real one', () => {
    const p = addPins(NO_PINS, [{ id: -1, afterId: 7 }, { id: -2, afterId: -1 }])
    expect([...remapPins(p, acked({ [-1]: 50 }))]).toEqual([[50, 7], [-2, 50]])
    expect([...remapPins(p, acked({ [-1]: 50, [-2]: 51 }))]).toEqual([[50, 7], [51, 50]])
  })

  it('a create refused goes, and rows created after it take its place (through refused rows before it too)', () => {
    const p = addPins(NO_PINS, [{ id: -1, afterId: 7 }, { id: -2, afterId: -1 }, { id: -3, afterId: -2 }])
    expect([...remapPins(p, acked({}), new Set([-1]))]).toEqual([[-2, 7], [-3, -2]])
    expect([...remapPins(p, acked({ [-3]: 60 }), new Set([-1, -2]))]).toEqual([[60, 7]])
  })

  it('keeps the same map when nothing was answered', () => {
    const p = addPins(NO_PINS, [{ id: -1, afterId: 7 }])
    expect(remapPins(p, () => null)).toBe(p)
    expect(remapPins(p, acked({ [-9]: 90 }), new Set([-8]))).toBe(p)
  })

  it('the ack of a 10,000-row paste maps every pin in one pass, well under 100ms', () => {
    const store = new FakeGridStore([])
    const { result } = renderHook(() => usePins(store, []))
    const P = 10_000
    act(() => result.current.pin(Array.from({ length: P }, (_, k) => ({ id: -1 - k, afterId: 7 }))))
    expect(result.current.pins.size).toBe(P)
    const t0 = performance.now()
    act(() => {
      for (let k = 0; k < P; k++) store.mapTemp(-1 - k, k === 5 ? null : 1000 + k) // one ack; the server refused row 5
    })
    const ms = performance.now() - t0
    const pins = result.current.pins
    expect(pins.size).toBe(P - 1)
    expect(pins.get(1000)).toBe(7)
    expect(pins.get(1000 + P - 1)).toBe(7)
    expect(pins.has(-1 - 5) || pins.has(1005)).toBe(false)
    expect([...pins.keys()].every((id) => id >= 1000)).toBe(true)
    expect(ms).toBeLessThan(100)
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
