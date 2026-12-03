import { afterEach, describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import type { ItemDto } from '../api/types'
import { DocProvider } from '../doc/DocProvider'
import { MemoryServer, PLAIN_OUT } from '../doc/memoryServer'
import { aligned, Drawing, KINDS, newElement, placedRows, shown, type Element } from './model'

const providers: DocProvider[] = []
afterEach(() => providers.splice(0).forEach((p) => p.destroy()))

const row = (id: number, name = `항목 ${id}`): ItemDto => ({
  id, type: 'SCREEN_IO', code: `SIO-${id}`, name, bizId: 3, systemId: null, origin: 'NEW', ownerId: null, ownerIds: [], status: null, parentId: 5,
  sortKey: String(id), fields: { io: '입력' }, version: 1, createdBy: 1, updatedBy: 1, updatedAt: '2026-11-26T00:00:00Z',
})

function side(server: MemoryServer, user: string) {
  const doc = new Y.Doc()
  const provider = new DocProvider({ url: 'ws://test/ws/doc/5', doc, connect: server.connector(user), backoffMs: [10], awarenessMs: 0, markdown: () => PLAIN_OUT })
  providers.push(provider)
  return { doc, provider, drawing: new Drawing(doc) }
}

async function live(...ps: DocProvider[]) {
  await expect.poll(() => ps.every((p) => p.getSnapshot().status === 'live')).toBe(true)
}

async function settled(server: MemoryServer, ...ps: DocProvider[]) {
  await expect.poll(() => ps.every((p) => p.getSnapshot().unsaved === 0)).toBe(true)
  await new Promise((r) => setTimeout(r, 0))
  return server
}

const frame = ({ id, x, y, w, h }: Element) => ({ id, x, y, w, h })

describe('drawing model', () => {
  it('kinds say which make a row, with the io a new row gets', () => {
    expect(Object.entries(KINDS).filter(([, k]) => k.io).map(([kind, k]) => [kind, k.io])).toEqual([
      ['input', '입력'], ['select', '입력'], ['check', '입력'], ['date', '입력'], ['output', '출력'],
    ])
    expect(KINDS.button.io).toBeUndefined()
    expect(Object.values(KINDS).map((k) => k.label)).toEqual(['입력칸', '선택', '체크', '날짜', '출력', '버튼', '상자', '글', '표', '그림'])
  })

  it('keeps what is added, moved, resized, restacked and removed, and undoes this user’s changes one step at a time', () => {
    const d = new Drawing(new Y.Doc())
    const [a] = d.add([newElement('input', { x: 10, y: 20 }, { item: 41 })])
    const [b] = d.add([newElement('button', { x: 10, y: 80 })])
    expect(d.elements().map((e) => [e.kind, e.z])).toEqual([['input', 1], ['button', 2]])
    expect(d.elements()[1]).toMatchObject({ kind: 'button', text: '버튼', w: KINDS.button.w, h: KINDS.button.h })

    d.setFrames([{ id: a, x: 30, y: 40 }])
    d.setFrames([{ id: b, w: 140, h: 48 }])
    d.restack([a], 'front')
    expect(d.byId(a)).toMatchObject({ x: 30, y: 40 })
    expect(d.elements().map((e) => e.id)).toEqual([b, a])
    expect(d.byId(b)).toMatchObject({ w: 140, h: 48 })
    d.remove([b])
    expect(d.elements().map((e) => e.id)).toEqual([a])

    d.undo.undo()
    expect(d.byId(b)).toMatchObject({ kind: 'button', w: 140, h: 48 })
    d.undo.undo()
    expect(d.elements().map((e) => e.id)).toEqual([a, b])
    d.undo.undo()
    expect(d.byId(b)).toMatchObject({ w: KINDS.button.w, h: KINDS.button.h })
    d.undo.redo()
    expect(d.byId(b)).toMatchObject({ w: 140, h: 48 })
  })

  it('restacks one step past the next element, or to either end', () => {
    const d = new Drawing(new Y.Doc())
    const [a, b, c, e] = d.add(['text', 'text', 'text', 'text'].map((k) => newElement(k as 'text', { x: 0, y: 0 })))
    const order = () => d.elements().map((x) => x.id)
    d.restack([a], 'forward')
    expect(order()).toEqual([b, a, c, e])
    d.restack([a, c], 'forward')
    expect(order()).toEqual([b, e, a, c])
    d.restack([c], 'back')
    expect(order()).toEqual([c, b, e, a])
    d.restack([b], 'backward')
    expect(order()).toEqual([b, c, e, a])
    d.restack([b], 'front')
    expect(order()).toEqual([c, e, a, b])
  })

  it('undo takes back only this user’s changes', () => {
    const doc = new Y.Doc()
    const mine = new Drawing(doc)
    const theirs = new Drawing(doc)
    const [a] = mine.add([newElement('text', { x: 0, y: 0 })])
    theirs.setFrames([{ id: a, x: 200 }])
    mine.undo.undo()
    expect(mine.byId(a)).toBeUndefined()
    expect(theirs.undo.canUndo()).toBe(true)
  })

  it('reads what another client wrote and drops what is not an element', () => {
    const doc = new Y.Doc()
    const d = new Drawing(doc)
    const raw = doc.getMap<Y.Map<unknown>>('drawing')
    const put = (key: string, fields: Record<string, unknown>) => {
      const m = new Y.Map<unknown>()
      for (const [k, v] of Object.entries(fields)) m.set(k, v)
      raw.set(key, m)
    }
    put('7', { kind: 'output', item: 9, x: 1, y: 2, w: 100, h: 30, z: 1 })
    put('8', { kind: 'output', x: 1, y: 2, w: 100, h: 30, z: 1 })
    put('9', { kind: 'wheel', x: 1, y: 2, w: 100, h: 30, z: 1 })
    put('10', { kind: 'text', text: 3, x: 1, y: 2, w: 100, h: 30, z: 1 })
    put('nope', { kind: 'text', text: '글', x: 1, y: 2, w: 100, h: 30, z: 1 })
    put('11', { kind: 'text', text: '글', x: Number.NaN, y: 2, w: 100, h: 30, z: 1 })
    expect(d.elements()).toEqual([{ id: 7, kind: 'output', item: 9, x: 1, y: 2, w: 100, h: 30, z: 1 }])
  })

  it('shows a bound widget only while its row is live, once per row, and lists rows not on the drawing', () => {
    const d = new Drawing(new Y.Doc())
    const [a, b, c] = d.add([
      newElement('input', { x: 0, y: 0 }, { item: 1 }), newElement('select', { x: 0, y: 40 }, { item: 2 }),
      newElement('text', { x: 0, y: 80 }),
    ])
    const [twin] = d.add([newElement('check', { x: 0, y: 120 }, { item: 1 })])
    const rows = new Map([[1, row(1)], [3, row(3)]])
    const keep = Math.min(a, twin)
    expect(shown(d.elements(), rows).map((w) => w.el.id).sort()).toEqual([keep, c].sort())
    expect(shown(d.elements(), rows).find((w) => w.el.id === keep)?.row?.name).toBe('항목 1')
    expect(b).toBeGreaterThan(0)
    expect([...placedRows(d.elements())].sort()).toEqual([1, 2])
  })

  it('aligns the chosen frames to the edges and middles of what they span', () => {
    const els = [{ id: 1, x: 10, y: 10, w: 100, h: 20 }, { id: 2, x: 50, y: 70, w: 40, h: 40 }]
    expect(aligned(els, 'left')).toEqual([{ id: 1, x: 10 }, { id: 2, x: 10 }])
    expect(aligned(els, 'right')).toEqual([{ id: 1, x: 10 }, { id: 2, x: 70 }])
    expect(aligned(els, 'center')).toEqual([{ id: 1, x: 10 }, { id: 2, x: 40 }])
    expect(aligned(els, 'top')).toEqual([{ id: 1, y: 10 }, { id: 2, y: 10 }])
    expect(aligned(els, 'bottom')).toEqual([{ id: 1, y: 90 }, { id: 2, y: 70 }])
    expect(aligned(els, 'middle')).toEqual([{ id: 1, y: 50 }, { id: 2, y: 40 }])
  })

  it('two people on the relay converge after moving and resizing the same widgets at once', async () => {
    const server = new MemoryServer(new Set(['ba1', 'ba2']))
    const one = side(server, 'ba1')
    const two = side(server, 'ba2')
    await live(one.provider, two.provider)
    const [a, b] = one.drawing.add([newElement('input', { x: 0, y: 0 }, { item: 1 }), newElement('box', { x: 300, y: 0 })])
    await settled(server, one.provider)
    await expect.poll(() => two.drawing.elements().length).toBe(2)

    // the same instant on both sides: each sends before it hears the other
    one.drawing.setFrames([{ id: a, x: 100, y: 100 }, { id: b, w: 500 }])
    two.drawing.setFrames([{ id: a, w: 320, h: 40 }, { id: b, x: 280, y: 60 }])
    one.drawing.setFrames([{ id: b, x: 330 }])
    two.drawing.setFrames([{ id: a, x: 90 }])
    await settled(server, one.provider, two.provider)

    await expect.poll(() => JSON.stringify(one.drawing.elements().map(frame))).toBe(JSON.stringify(two.drawing.elements().map(frame)))
    const end = one.drawing.elements()
    expect(end.find((e) => e.id === a)).toMatchObject({ w: 320, h: 40 })
    expect(end.find((e) => e.id === b)).toMatchObject({ w: 500 })
    expect([90, 100]).toContain(end.find((e) => e.id === a)!.x)
    expect([280, 330]).toContain(end.find((e) => e.id === b)!.x)

    const late = side(server, 'ba1')
    await live(late.provider)
    expect(late.drawing.elements().map(frame)).toEqual(end.map(frame))
  })

  it('two people who placed one row at once end with its lowest widget only, though both clean at the same moment', async () => {
    const server = new MemoryServer(new Set(['ba1', 'ba2']))
    const one = side(server, 'ba1')
    const two = side(server, 'ba2')
    await live(one.provider, two.provider)
    const [kept] = one.drawing.add([newElement('input', { x: 0, y: 0 }, { item: 1 })])
    const [extra] = two.drawing.add([newElement('select', { x: 200, y: 0 }, { item: 1 })])
    const [free] = one.drawing.add([newElement('text', { x: 0, y: 80 })])
    await settled(server, one.provider, two.provider)
    await expect.poll(() => [one.drawing.elements().length, two.drawing.elements().length]).toEqual([3, 3])
    const lowest = Math.min(kept, extra)

    const before = server.head()
    one.drawing.dedupe()
    two.drawing.dedupe()
    await settled(server, one.provider, two.provider)

    for (const d of [one.drawing, two.drawing]) expect(d.elements().map((e) => e.id).sort()).toEqual([lowest, free].sort())
    expect(server.stored.slice(before).map((u) => u.user).sort()).toEqual(['ba1', 'ba2'])
    expect(two.drawing.dedupe()).toBe(false)

    one.drawing.undo.undo()
    expect(one.drawing.elements().map((e) => e.id)).toEqual([lowest])
  })
})

