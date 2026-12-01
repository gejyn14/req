import { describe, expect, it } from 'vitest'
import { contentWidthFor, displayRows, scrollLeftFor } from './layout'

describe('displayRows', () => {
  it('puts each group header above its first row and maps both ways', () => {
    const d = displayRows(3, [{ key: 'a', label: 'A', count: 2, at: 0 }, { key: 'b', label: 'B', count: 1, at: 2 }])
    expect(d.count).toBe(5)
    expect(Array.from({ length: 5 }, (_, i) => d.at(i))).toEqual([-1, 0, 1, -2, 2])
    expect([0, 1, 2, 3].map(d.displayOf)).toEqual([1, 2, 4, 5])
  })

  it('draws the lines under a row right after it, before the next group header', () => {
    const sub = (at: number, id: number) => ({ key: String(id), at, id, type: 'BA_REQ', tag: '명세', code: `S${id}`, name: null, status: null, who: null })
    const d = displayRows(3, [{ key: 'b', label: 'B', count: 1, at: 2 }], [sub(1, 7), sub(2, 8), sub(3, 9)])
    expect(d.count).toBe(7)
    expect(Array.from({ length: 7 }, (_, i) => d.at(i))).toEqual([0, -2, 1, -3, -1, 2, -4])
    expect([0, 1, 2, 3].map(d.displayOf)).toEqual([0, 2, 5, 7])
  })

  it('without groups is the identity', () => {
    const d = displayRows(4, [])
    expect([d.count, d.at(2), d.displayOf(3)]).toEqual([4, 2, 3])
  })
})

describe('scrollLeftFor', () => {
  // Row number 50, two frozen columns of 100, then five of 200: frozen width 250.
  const offsets = [0, 50, 150, 250, 450, 650, 850, 1050, 1250]
  const fc = 3

  it('leaves frozen and visible columns alone', () => {
    expect(scrollLeftFor(offsets, fc, 1, 0, 800)).toBeNull()
    expect(scrollLeftFor(offsets, fc, 4, 0, 800)).toBeNull()
  })

  it('a column under the frozen ones starts at the frozen edge', () => {
    expect(scrollLeftFor(offsets, fc, 3, 300, 800)).toBe(0)
    expect(scrollLeftFor(offsets, fc, 4, 300, 800)).toBe(200)
  })

  it('a column past the right edge comes in whole, with a column start at the frozen edge', () => {
    // 650..850 needs scrollLeft ≥ 50; the first column start at the frozen edge that shows it is 450 (scrollLeft 200).
    expect(scrollLeftFor(offsets, fc, 5, 0, 800)).toBe(200)
    expect(scrollLeftFor(offsets, fc, 7, 0, 800)).toBe(600)
  })
})

describe('contentWidthFor', () => {
  const offsets = [0, 50, 150, 250, 450, 650, 850, 1050, 1250]

  it('adds just enough room that the right end, scrolled to, has a column start at the frozen edge', () => {
    // 700px wide: 450px scroll past the frozen 250. Columns from 850 (400px) fit; from 650 (600px) do not.
    expect(contentWidthFor(offsets, 3, 700)).toBe(850 - 250 + 700)
    // 850px: from 650 (600px) just fits after the frozen 250, so the plain scroll end already starts there.
    expect(contentWidthFor(offsets, 3, 850)).toBe(1250)
  })

  it('is the columns\' width when everything fits or nothing scrolls past the frozen columns', () => {
    expect(contentWidthFor(offsets, 3, 1300)).toBe(1250)
    expect(contentWidthFor(offsets, 3, 200)).toBe(1250)
  })
})
