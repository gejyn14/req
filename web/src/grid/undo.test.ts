import { describe, expect, it } from 'vitest'
import { UndoStack } from './undo'

/** Cell values by `${itemId}|${field}`. */
function cells(init: Record<string, unknown> = {}) {
  const m = new Map(Object.entries(init))
  return {
    get: (itemId: number, field: string) => m.get(`${itemId}|${field}`),
    set: (itemId: number, field: string, v: unknown) => void m.set(`${itemId}|${field}`, v),
  }
}

describe('UndoStack', () => {
  it('inverts edits, creates and deletes', () => {
    const s = new UndoStack()
    const c = cells({ '1|name': 'new', '2|name': 'b2' })
    s.push({ edits: [{ itemId: 1, field: 'name', before: 'old', after: 'new' }], createdIds: [50, 51], deletedIds: [7] })
    expect(s.canUndo).toBe(true)
    const u = s.undo(c.get)!
    expect(u.skipped).toBe(0)
    expect(u.batch).toEqual({ edits: [{ itemId: 1, field: 'name', value: 'old' }], deletes: [50, 51], restores: [7] })
    expect(s.canUndo).toBe(false)
    expect(s.canRedo).toBe(true)

    c.set(1, 'name', 'old')
    const r = s.redo(c.get)!
    expect(r.batch).toEqual({ edits: [{ itemId: 1, field: 'name', value: 'new' }], restores: [50, 51], deletes: [7] })
    expect(s.canUndo).toBe(true)
  })

  it('skips cells changed by someone else and reports the count', () => {
    const s = new UndoStack()
    s.push({
      edits: [
        { itemId: 1, field: 'name', before: 'a', after: 'b' },
        { itemId: 2, field: 'name', before: null, after: 'x' },
        { itemId: 3, field: 'fields.fn', before: undefined, after: ['조회', '등록'] },
      ],
      createdIds: [], deletedIds: [],
    })
    const c = cells({ '1|name': 'someone', '2|name': 'x', '3|fields.fn': ['조회', '등록'] })
    const u = s.undo(c.get)!
    expect(u.skipped).toBe(1)
    expect(u.batch).toEqual({ edits: [{ itemId: 2, field: 'name', value: null }, { itemId: 3, field: 'fields.fn', value: null }] })
  })

  it('treats null, undefined and empty as the same empty value', () => {
    const s = new UndoStack()
    s.push({ edits: [{ itemId: 1, field: 'fields.x', before: 'v', after: null }], createdIds: [], deletedIds: [] })
    expect(s.undo(cells().get)!.skipped).toBe(0)
  })

  it('moves go back to the old anchor and forward again, in order', () => {
    const s = new UndoStack()
    s.push({ edits: [], createdIds: [], deletedIds: [], moves: [{ itemId: 3, before: 2, after: null }, { itemId: 4, before: 3, after: 3 }] })
    expect(s.undo(cells().get)!.batch).toEqual({ moves: [{ itemId: 3, afterId: 2 }, { itemId: 4, afterId: 3 }] })
    expect(s.redo(cells().get)!.batch).toEqual({ moves: [{ itemId: 3, afterId: null }, { itemId: 4, afterId: 3 }] })
  })

  it('a new push clears redo, and the stack keeps the last 100 groups', () => {
    const s = new UndoStack()
    for (let i = 0; i < 105; i++) s.push({ edits: [{ itemId: i, field: 'name', before: 'a', after: 'b' }], createdIds: [], deletedIds: [] })
    const c = { get: () => 'b' }
    let n = 0
    while (s.undo(c.get)) n++
    expect(n).toBe(100)
    expect(s.canRedo).toBe(true)
    s.push({ edits: [{ itemId: 1, field: 'name', before: 'a', after: 'c' }], createdIds: [], deletedIds: [] })
    expect(s.canRedo).toBe(false)
    expect(s.redo(c.get)).toBeNull()
  })

  it('an empty group is not pushed', () => {
    const s = new UndoStack()
    s.push({ edits: [], createdIds: [], deletedIds: [] })
    expect(s.canUndo).toBe(false)
  })

  it('follows a temp id to its real id, and forgets a refused create', () => {
    const s = new UndoStack()
    s.push({ edits: [], createdIds: [-5, -6], deletedIds: [] })
    s.push({ edits: [{ itemId: -5, field: 'name', before: null, after: 'x' }, { itemId: -6, field: 'name', before: null, after: 'y' }], createdIds: [], deletedIds: [] })
    s.push({ edits: [], createdIds: [], deletedIds: [], moves: [{ itemId: 9, before: -5, after: null }] })
    s.remap(-5, 50)
    s.drop(-6)
    const c = cells({ '50|name': 'x' })
    expect(s.undo(c.get)!.batch).toEqual({ moves: [{ itemId: 9, afterId: 50 }] })
    expect(s.undo(c.get)!.batch).toEqual({ edits: [{ itemId: 50, field: 'name', value: null }] })
    expect(s.undo(c.get)!.batch).toEqual({ deletes: [50] })
    expect(s.canUndo).toBe(false)
  })

  it('settles a group on its ack to the values the server stored, dropping refused cells', () => {
    const s = new UndoStack()
    s.push({
      op: 'p1',
      edits: [
        { itemId: 1, field: 'fields.due', before: null, after: '2026. 11. 24.' },
        { itemId: 2, field: 'fields.due', before: '2026-01-01', after: 'not a date' },
      ],
      createdIds: [], deletedIds: [],
    })
    // A later edit of the same cell captured the paste's raw text as its before.
    s.push({ op: 'p2', edits: [{ itemId: 1, field: 'fields.due', before: '2026. 11. 24.', after: '2026-12-01' }], createdIds: [], deletedIds: [] })
    const server = cells({ '1|fields.due': '2026-11-24', '2|fields.due': '2026-01-01' })
    s.settle('p1', server.get)
    server.set(1, 'fields.due', '2026-12-01')
    s.settle('p2', server.get)
    const shown = cells({ '1|fields.due': '2026-12-01', '2|fields.due': '2026-01-01' })
    expect(s.undo(shown.get)!.batch).toEqual({ edits: [{ itemId: 1, field: 'fields.due', value: '2026-11-24' }] })
    shown.set(1, 'fields.due', '2026-11-24')
    const u = s.undo(shown.get)!
    expect(u).toEqual({ batch: { edits: [{ itemId: 1, field: 'fields.due', value: null }] }, skipped: 0 })
  })

  it('a group that settles to nothing is dropped', () => {
    const s = new UndoStack()
    s.push({ op: 'p', edits: [{ itemId: 1, field: 'name', before: 'a', after: 'a ' }], createdIds: [], deletedIds: [] })
    s.settle('p', () => 'a')
    expect(s.canUndo).toBe(false)
  })

  it('an undone group settles its before values on the undo ack, for redo', () => {
    const s = new UndoStack()
    s.push({ op: 'p', edits: [{ itemId: 1, field: 'owner', before: 5, after: 6 }], createdIds: [], deletedIds: [] })
    s.undo(() => 6)
    s.tag('u')
    s.settle('u', () => 6) // the server refused to put 5 back: redo has nothing to do there
    expect(s.redo(() => 6)).toEqual({ batch: { edits: [{ itemId: 1, field: 'owner', value: 6 }] }, skipped: 0 })
  })

  it('an ack of a 2,000-row paste follows every temp id at once, not the whole stack once per row', () => {
    const s = new UndoStack()
    const temps = Array.from({ length: 2_000 }, (_, i) => -(i + 1))
    const fields = ['name', 'fields.menu_path', 'fields.content', 'fields.job_no']
    s.push({ edits: [{ itemId: 7, field: 'name', before: 'a', after: 'b' }], createdIds: [], deletedIds: [] })
    s.push({ edits: temps.flatMap((t) => fields.map((f) => ({ itemId: t, field: f, before: null, after: `${t}${f}` }))), createdIds: [...temps], deletedIds: [] })
    const t0 = performance.now()
    for (const t of temps) s.remap(t, 1_000 - t) // what the store's onTempMapped calls, once per created row
    const ms = performance.now() - t0
    expect(ms).toBeLessThan(10)
    const c = cells({ '7|name': 'b', ...Object.fromEntries(temps.flatMap((t) => fields.map((f) => [`${1_000 - t}|${f}`, `${t}${f}`]))) })
    const undo = s.undo(c.get)!.batch
    expect(undo.deletes).toEqual(temps.map((t) => 1_000 - t))
    expect(undo.edits).toHaveLength(8_000)
    expect(undo.edits!.every((e) => e.itemId > 1_000)).toBe(true)
    expect(s.undo(c.get)!.batch).toEqual({ edits: [{ itemId: 7, field: 'name', value: 'a' }] })
  })
})
