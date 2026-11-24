import { act, renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { addPins, holdRows, NO_PINS, remapPins, usePins } from './pins'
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

  describe('holdRows: the active row and rows edited here stay where they were until the view changes', () => {
    const live = (...ids: number[]) => (id: number) => ids.includes(id)
    const all = () => true

    it('a watched row a filter now drops stays, right after the row shown before it', () => {
      expect([...holdRows([1, 2, 3], [1, 3], [2], all, NO_PINS, false)!]).toEqual([[2, 1]])
      expect([...holdRows([2, 3], [3], [2], all, NO_PINS, false)!]).toEqual([[2, null]])
    })

    it('a watched row a sort now moves stays in place; one whose neighbour left or arrived has not moved', () => {
      // 2 was renamed and sorts last: held after 1.
      expect([...holdRows([1, 2, 3, 4], [1, 3, 4, 2], [2], all, NO_PINS, true)!]).toEqual([[2, 1]])
      // 1, the row before 2, moved away; 2 is still before 3: in place.
      expect(holdRows([1, 2, 3, 4], [2, 3, 4, 1], [2], all, NO_PINS, true)).toBeNull()
      // A new row 9 arrived right before 2; 5 was deleted: 2 has not moved.
      expect(holdRows([1, 5, 2, 3], [1, 9, 2, 3], [2], all, NO_PINS, true)).toBeNull()
      // Without a sort a row cannot move, only leave.
      expect(holdRows([1, 2, 3], [2, 1, 3], [2], all, NO_PINS, false)).toBeNull()
    })

    it('two watched rows that both moved stay together, the second after the first', () => {
      expect([...holdRows([1, 2, 3, 4], [1, 4, 3, 2], [3, 2], all, NO_PINS, true)!]).toEqual([[2, 1], [3, 2]])
    })

    it('a deleted watched row is let go, and nothing changes when nothing moved', () => {
      expect(holdRows([1, 2, 3], [1, 3], [2], live(1, 3), NO_PINS, true)).toBeNull()
      expect(holdRows([1, 2, 3], [1, 2, 3], [2], all, NO_PINS, true)).toBeNull()
      const pinned = addPins(NO_PINS, [{ id: 2, afterId: 1 }])
      expect(holdRows([1, 2, 3], [1, 2, 3], [2], all, pinned, true)).toBeNull()
    })

    it('a pin whose anchor was deleted follows the anchor\'s own anchor, not the end of the list', () => {
      // -1 was created after 7, -2 after -1; then 7 is deleted: -1 takes 7's place (after 6), -2 stays after -1.
      const pins = addPins(NO_PINS, [{ id: -1, afterId: 7 }, { id: -2, afterId: -1 }])
      const next = holdRows([6, 7, -1, -2, 8], [6, 8, -1, -2], [], live(6, 8, -1, -2), pins, true)!
      expect([...next]).toEqual([[-1, 6], [-2, -1]])
      // A pinned anchor deleted: its rows follow that pin's own anchor.
      const chain = addPins(NO_PINS, [{ id: 20, afterId: 6 }, { id: 21, afterId: 20 }])
      expect([...holdRows([6, 20, 21], [6, 21], [], live(6, 21), chain, true)!]).toEqual([[21, 6]])
    })
  })
})
