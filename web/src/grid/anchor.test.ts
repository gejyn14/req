import { describe, expect, it } from 'vitest'
import { anchorAt, anchorSel, followIds, gridIndex, locate, rowIndexOf, sameAnchor, toSel } from './anchor'
import { move, single } from './selection'

const cols = ['name', 'biz']

describe('anchor', () => {
  it('keeps the anchored item when a row is inserted above it', () => {
    const before = gridIndex([10, 20, 30], cols)
    const a = anchorAt({ r: 1, c: 0 }, before)
    expect(a).toEqual({ id: 20, key: 'name', r: 1, c: 0 })
    expect(locate(a, gridIndex([5, 10, 20, 30], cols))).toEqual({ r: 2, c: 0 })
    expect(locate(a, gridIndex([10, 30], cols.concat()))).toEqual({ r: 1, c: 0 }) // deleted: the row now at its place
  })

  it('moves relative to the item, not the old index: Enter after an insert above goes to the next item', () => {
    const before = gridIndex([10, 20, 30], cols)
    const s = anchorSel(single(0, 0), before) // on item 10
    const after = gridIndex([5, 10, 20, 30], cols) // someone inserted 5 on top
    const cur = toSel(s, after)
    expect(cur.focus).toEqual({ r: 1, c: 0 })
    const next = anchorSel(move(cur, 1, 0, false, { rows: 4, cols: 2 }), after)
    expect(next.focus.id).toBe(20)
  })

  it('a deleted row clamps to the nearest remaining row', () => {
    const ix = gridIndex([10, 20, 30], cols)
    expect(locate(anchorAt({ r: 2, c: 1 }, ix), gridIndex([10, 20], cols))).toEqual({ r: 1, c: 1 })
    expect(locate(anchorAt({ r: 0, c: 0 }, ix), gridIndex([20, 30], cols))).toEqual({ r: 0, c: 0 })
  })

  it('keeps the column when a field is inserted before it, and clamps when it is removed', () => {
    const ix = gridIndex([10], ['name', 'biz', 'fields.x'])
    const onBiz = anchorAt({ r: 0, c: 1 }, ix)
    expect(locate(onBiz, gridIndex([10], ['name', 'fields.new', 'biz', 'fields.x']))).toEqual({ r: 0, c: 2 })
    const onX = anchorAt({ r: 0, c: 2 }, ix)
    expect(locate(onX, gridIndex([10], ['name', 'biz']))).toEqual({ r: 0, c: 1 })
  })

  it('an empty list anchors nothing and locates at the origin', () => {
    const ix = gridIndex([], cols)
    const a = anchorAt({ r: 3, c: 1 }, ix)
    expect(a.id).toBeNull()
    expect(locate(a, ix)).toEqual({ r: 0, c: 1 })
    expect(locate(a, gridIndex([7, 8], cols))).toEqual({ r: 0, c: 1 })
  })

  it('a range keeps both ends on their items', () => {
    const before = gridIndex([10, 20, 30, 40], cols)
    const s = anchorSel({ anchor: { r: 1, c: 0 }, focus: { r: 2, c: 1 } }, before)
    expect(toSel(s, gridIndex([1, 10, 20, 30, 40], cols))).toEqual({ anchor: { r: 2, c: 0 }, focus: { r: 3, c: 1 } })
  })

  it('sameAnchor compares ids, keys and last indices', () => {
    const ix = gridIndex([10, 20], cols)
    const a = anchorSel(single(1, 1), ix)
    expect(sameAnchor(a, anchorSel(single(1, 1), ix))).toBe(true)
    expect(sameAnchor(a, anchorSel(single(1, 1), gridIndex([10, 99], cols)))).toBe(false)
    const moved = gridIndex([5, 10, 20], cols)
    expect(sameAnchor(a, anchorSel(toSel(a, moved), moved))).toBe(false) // same item, new index
  })

  it('follows a created row from its temp id to its real id', () => {
    const ix = gridIndex([7, 10, 50], cols)
    const real = (id: number) => (id === -3 ? 50 : null)
    const s = { anchor: { id: 10, key: 'name', r: 1, c: 0 }, focus: { id: -3, key: 'biz', r: 2, c: 1 } }
    expect(followIds(s, ix, real)).toEqual({ anchor: s.anchor, focus: { id: 50, key: 'biz', r: 2, c: 1 } })
    const same = { anchor: s.anchor, focus: s.anchor }
    expect(followIds(same, ix, real)).toBe(same)
    expect(rowIndexOf(-3, ix, real)).toBe(2)
    expect(rowIndexOf(-4, ix, real)).toBeUndefined()
  })
})
