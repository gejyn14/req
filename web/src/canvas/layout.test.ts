import { describe, expect, it } from 'vitest'
import { bounds, linkEnds, type Rect } from './geometry'
import { MoveHistory } from './history'
import { layoutAll, placeNew } from './layout'

const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height

describe('layout', () => {
  it('lays boxes out without overlap, linked ones in ranks, and lone ones in rows rather than one long column', () => {
    const boxes = Array.from({ length: 40 }, (_, k) => ({ id: k + 1, width: 240, height: 100 + (k % 3) * 20 }))
    const at = layoutAll(boxes, [{ from: 1, to: 2 }, { from: 1, to: 3 }, { from: 3, to: 4 }])
    const rects = boxes.map((b) => ({ ...at.get(b.id)!, width: b.width, height: b.height }))
    for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) expect(overlaps(rects[i], rects[j]), `${i} ${j}`).toBe(false)
    expect(at.get(2)!.y).toBeGreaterThan(at.get(1)!.y)
    const all = bounds(rects)!
    expect(all.width / all.height).toBeGreaterThan(0.5)
    expect(all.width / all.height).toBeLessThan(4)
  })

  it('places new boxes to the right of those already placed', () => {
    const at = placeNew([{ x: 0, y: 0, width: 240, height: 100 }, { x: 300, y: 50, width: 240, height: 100 }], [{ id: 9, width: 240, height: 80 }], [])
    expect(at.get(9)!.x).toBeGreaterThan(540)
    expect(at.get(9)!.y).toBe(0)
  })

  it('a line between two boxes runs from border to border', () => {
    const e = linkEnds({ x: 0, y: 0, width: 100, height: 50 }, { x: 300, y: 0, width: 100, height: 50 })
    expect(e.from).toEqual({ x: 100, y: 25 })
    expect(e.to).toEqual({ x: 300, y: 25 })
    expect(e.angle).toBe(0)
  })
})

describe('MoveHistory', () => {
  it('takes a step back and makes it again; a new step drops what was undone', () => {
    const h = new MoveHistory()
    h.record([{ id: 1, from: { x: 0, y: 0 }, to: { x: 5, y: 5 } }])
    expect(h.undo()).toEqual([{ id: 1, from: { x: 5, y: 5 }, to: { x: 0, y: 0 } }])
    expect(h.canRedo).toBe(true)
    expect(h.redo()).toEqual([{ id: 1, from: { x: 0, y: 0 }, to: { x: 5, y: 5 } }])
    h.undo()
    h.record([{ id: 2, from: { x: 0, y: 0 }, to: { x: 1, y: 1 } }])
    expect(h.canRedo).toBe(false)
    expect(h.undo()![0].id).toBe(2)
    expect(h.undo()).toBeNull()
  })
})
