import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ItemDto } from '../api/types'
import { FakeBoardSocket } from '../canvas/testing'
import type { DiagramPayload } from './api'
import { DiagramStore } from './DiagramStore'

const P = 1
const SI = 3
const OTHER = 4

function item(id: number, over: Partial<ItemDto> = {}): ItemDto {
  return {
    id, type: 'ENTITY', code: `ENT-${id}`, name: `엔터티${id}`, bizId: SI, systemId: null, origin: '신규', ownerId: null, status: null,
    parentId: null, sortKey: String(id), fields: {}, version: 1, createdBy: 1, updatedBy: 1, updatedAt: '', ...over,
  }
}

function payload(over: Partial<DiagramPayload> = {}): DiagramPayload {
  return {
    diagram: { id: 50, projectId: P, type: 'ENTITY', bizId: SI, name: null, version: 1 },
    nodes: [{ itemId: 1, x: 0, y: 0, hidden: false, version: 1 }],
    items: [item(1)], children: [], links: [], ends: [], ...over,
  }
}

function setup(get: (path: string) => Promise<unknown>) {
  const socket = new FakeBoardSocket()
  const api = { get: vi.fn(get) as <T>(path: string) => Promise<T>, put: vi.fn() as <T>(path: string, body: unknown) => Promise<T> }
  const store = new DiagramStore({ project: P, type: 'ENTITY', childType: 'ENTITY_ATTR', diagramId: 50, socket, api })
  return { socket, api, store }
}

const items = (store: DiagramStore) => store.getSnapshot().items.map((i) => i.id)

describe('DiagramStore', () => {
  afterEach(() => vi.useRealTimers())

  it('replays what the lists said while the diagram was being read', async () => {
    let answer!: (p: DiagramPayload) => void
    const { socket, store } = setup(() => new Promise((r) => (answer = r)))
    const loading = store.load()
    await Promise.resolve()
    socket.emit({ t: 'items', project: P, type: 'ENTITY', parent: null, by: 2, batchId: 'b', items: [item(1, { name: '고객', version: 2 })], deleted: [] })
    answer(payload())
    await loading
    expect(store.getSnapshot().items[0].name).toBe('고객')
    expect(store.getSnapshot().live).toBe(true)
  })

  it('a 업무 view takes in an item that moves into its 업무, reading the diagram again for its rows, and lets go of one that moves out', async () => {
    vi.useFakeTimers()
    const { socket, api, store } = setup(async () => payload())
    await store.load()
    socket.emit({ t: 'items', project: P, type: 'ENTITY', parent: null, by: 2, batchId: 'b', items: [item(2, { version: 4 })], deleted: [] })
    socket.emit({ t: 'items', project: P, type: 'ENTITY', parent: null, by: 2, batchId: 'c', items: [item(1, { bizId: OTHER, version: 2 })], deleted: [] })
    expect(items(store)).toEqual([2])
    await vi.advanceTimersByTimeAsync(200)
    expect(api.get).toHaveBeenCalledTimes(2)
  })

  it('a new item of its 업무 needs no second read: it has no rows yet', async () => {
    vi.useFakeTimers()
    const { socket, api, store } = setup(async () => payload())
    await store.load()
    socket.emit({ t: 'items', project: P, type: 'ENTITY', parent: null, by: 2, batchId: 'b', items: [item(2)], deleted: [] })
    socket.emit({ t: 'items', project: P, type: 'ENTITY', parent: null, by: 2, batchId: 'c', items: [item(9, { bizId: OTHER })], deleted: [] })
    expect(items(store)).toEqual([1, 2])
    await vi.advanceTimersByTimeAsync(200)
    expect(api.get).toHaveBeenCalledTimes(1)
  })

  it('a named diagram ignores list rows not placed in it, and a box taken off it leaves the view', async () => {
    const { socket, store } = setup(async () => payload({ diagram: { id: 50, projectId: P, type: 'ENTITY', bizId: null, name: '주문', version: 1 } }))
    await store.load()
    socket.emit({ t: 'items', project: P, type: 'ENTITY', parent: null, by: 2, batchId: 'b', items: [item(2)], deleted: [] })
    expect(items(store)).toEqual([1])
    socket.emit({ t: 'diagram', diagram: 50, by: 2, nodes: [{ itemId: 1, x: 0, y: 0, hidden: true, version: 2 }] })
    expect(items(store)).toEqual([])
  })

  it('subscribes again and reads the diagram again after a reconnect', async () => {
    const { socket, api, store } = setup(async () => payload())
    await store.load()
    socket.drop()
    expect(store.getSnapshot().live).toBe(false)
    socket.sent = []
    socket.reopen()
    await vi.waitFor(() => expect(store.getSnapshot().live).toBe(true))
    expect(socket.sent.map((m) => m.t)).toEqual(['sub', 'sub', 'dsub', 'ping'])
    expect(api.get).toHaveBeenCalledTimes(2)
    store.dispose()
    expect(socket.sent.slice(-3).map((m) => m.t)).toEqual(['unsub', 'unsub', 'dunsub'])
  })
})
