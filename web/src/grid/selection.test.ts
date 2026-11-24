import { describe, expect, it } from 'vitest'
import { cells, contains, move, range, selectAll, single, type Sel } from './selection'

const bounds = { rows: 10, cols: 5 }

describe('selection', () => {
  it('move clamps to bounds', () => {
    expect(move(single(0, 0), -1, -1, false, bounds)).toEqual(single(0, 0))
    expect(move(single(9, 4), 3, 2, false, bounds)).toEqual(single(9, 4))
    expect(move(single(2, 2), 1, 1, false, bounds)).toEqual(single(3, 3))
  })

  it('move clamps an empty list to row 0', () => {
    expect(move(single(0, 1), 1, 0, false, { rows: 0, cols: 3 })).toEqual(single(0, 1))
  })

  it('shift-extend keeps anchor', () => {
    const s = move(move(single(2, 1), 1, 0, true, bounds), 0, 2, true, bounds)
    expect(s.anchor).toEqual({ r: 2, c: 1 })
    expect(s.focus).toEqual({ r: 3, c: 3 })
  })

  it('a plain move collapses an extended selection onto the moved focus', () => {
    const s: Sel = { anchor: { r: 1, c: 1 }, focus: { r: 4, c: 3 } }
    expect(move(s, 1, 0, false, bounds)).toEqual(single(5, 3))
  })

  it('range normalizes reversed selection', () => {
    expect(range({ anchor: { r: 5, c: 3 }, focus: { r: 1, c: 0 } })).toEqual({ r1: 1, r2: 5, c1: 0, c2: 3 })
  })

  it('cells() of 2×3 range has 6 cells', () => {
    const all = cells({ anchor: { r: 3, c: 2 }, focus: { r: 2, c: 0 } })
    expect(all).toHaveLength(6)
    expect(all[0]).toEqual({ r: 2, c: 0 })
    expect(all[5]).toEqual({ r: 3, c: 2 })
  })

  it('selectAll spans every cell with the anchor top-left', () => {
    expect(selectAll(bounds)).toEqual({ anchor: { r: 0, c: 0 }, focus: { r: 9, c: 4 } })
  })

  it('contains tests a cell against the normalized range', () => {
    const r = range({ anchor: { r: 4, c: 2 }, focus: { r: 2, c: 1 } })
    expect(contains(r, 3, 1)).toBe(true)
    expect(contains(r, 5, 1)).toBe(false)
  })
})
