import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ItemDto, LinkView, ListPayload } from '../api/types'
import { ListStore } from './ListStore'
import type { ClientMsg, MsgOf, OutboxEntry, ServerMsg, SocketLike, SocketState } from './SyncSocket'

const P = 1

/** An in-memory socket: records what the store sends and delivers server messages on demand. */
class FakeSocket implements SocketLike {
  state: SocketState = 'open'
  sent: ClientMsg[] = []
  /** Ops the store said it still owes the server. */
  tracked = new Set<string>()
  /** What the store handed over when it went away. */
  adopted: OutboxEntry[] = []
  /** When false, barrier() waits until pong() is called. */
  autoPong = true
  private handlers = new Map<string, Set<(m: ServerMsg) => void>>()
  private stateHandlers = new Set<(s: SocketState) => void>()
  private barriers: { resolve: () => void; reject: (e: Error) => void }[] = []

  send(msg: ClientMsg): boolean {
    if (this.state !== 'open') return false
    this.sent.push(structuredClone(msg))
    return true
  }

  on<T extends ServerMsg['t']>(t: T, h: (m: MsgOf<T>) => void): () => void {
    const set = this.handlers.get(t) ?? new Set()
    set.add(h as (m: ServerMsg) => void)
    this.handlers.set(t, set)
    return () => set.delete(h as (m: ServerMsg) => void)
  }

  onState(h: (s: SocketState) => void): () => void {
    this.stateHandlers.add(h)
    return () => this.stateHandlers.delete(h)
  }

  barrier(): Promise<void> {
    if (this.state !== 'open') return Promise.reject(new Error('closed'))
    this.sent.push({ t: 'ping' })
    if (this.autoPong) return Promise.resolve()
    return new Promise((resolve, reject) => this.barriers.push({ resolve, reject }))
  }

  track(op: string): void {
    this.tracked.add(op)
  }

  untrack(op: string): void {
    this.tracked.delete(op)
  }

  adopt(entries: OutboxEntry[]): void {
    for (const e of entries) this.tracked.delete(e.op)
    this.adopted.push(...structuredClone(entries))
  }

  pong(): void {
    this.barriers.shift()?.resolve()
  }

  emit(m: ServerMsg): void {
    this.handlers.get(m.t)?.forEach((h) => h(m))
  }

  drop(): void {
    this.state = 'closed'
    this.barriers.splice(0).forEach((b) => b.reject(new Error('closed')))
    this.stateHandlers.forEach((h) => h('closed'))
  }

  reopen(): void {
    this.state = 'open'
    this.stateHandlers.forEach((h) => h('open'))
  }

  batches(): Extract<ClientMsg, { t: 'batch' }>[] {
    return this.sent.filter((m): m is Extract<ClientMsg, { t: 'batch' }> => m.t === 'batch')
  }

  types(): string[] {
    return this.sent.map((m) => m.t)
  }
}

/** A REST stand-in: answers list GETs with what `payload` holds at call time; held GETs wait for release(). */
class FakeApi {
  payload: ListPayload
  calls: string[] = []
  private toHold = 0
  private held: (() => void)[] = []

  constructor(items: ItemDto[], links: LinkView[] = []) {
    this.payload = { templateVersion: 1, items, links, commentCounts: {}, attachmentCounts: {} }
  }

  /** The next GET (one more per call) waits until release() is called. */
  holdNext(): void {
    this.toHold++
  }

  /** Lets the oldest held GET answer. */
  release(): void {
    this.held.shift()?.()
  }

  get = async <T,>(path: string): Promise<T> => {
    this.calls.push(path)
    const snapshot = structuredClone(this.payload)
    if (this.toHold > 0) {
      this.toHold--
      await new Promise<void>((resolve) => this.held.push(resolve))
    }
    return snapshot as T
  }
}

function item(over: Partial<ItemDto> & { id: number }): ItemDto {
  return {
    type: 'SCREEN', code: `SCR-${over.id}`, name: `화면 ${over.id}`, bizId: 3, systemId: null, origin: 'CURRENT', ownerId: null,
    status: '작성중', parentId: null, sortKey: `a${over.id}`, fields: {}, version: 1, updatedBy: 9, updatedAt: '2026-11-24T00:00:00Z',
    ...over,
  }
}

function itemsMsg(items: ItemDto[], deleted: number[] = [], key: { type?: string; parent?: number | null } = {}): ServerMsg {
  return { t: 'items', project: P, type: key.type ?? 'SCREEN', parent: key.parent ?? null, by: 9, batchId: 'b', items, deleted }
}

function ack(op: string, extra: Partial<MsgOf<'ack'>> = {}): ServerMsg {
  return { t: 'ack', op, batchId: 'b', rejected: [], createdIds: [], ...extra }
}

const flush = () => new Promise((r) => setTimeout(r, 0))

async function setup(items: ItemDto[], opts: { type?: string; parent?: number | null; links?: LinkView[] } = {}) {
  const socket = new FakeSocket()
  const api = new FakeApi(items, opts.links)
  const store = new ListStore({ project: P, type: opts.type ?? 'SCREEN', parent: opts.parent ?? null, socket, api })
  await store.load()
  return { socket, api, store }
}

describe('ListStore', () => {
  afterEach(() => vi.useRealTimers())

  it('loads with sub, then a barrier, then the REST list', async () => {
    const { socket, api, store } = await setup([item({ id: 1 }), item({ id: 2 })])
    expect(socket.types()).toEqual(['sub', 'ping'])
    expect(socket.sent[0]).toEqual({ t: 'sub', project: P, type: 'SCREEN', parent: null })
    expect(api.calls).toEqual([`/api/projects/${P}/items?type=SCREEN`])
    const s = store.getSnapshot()
    expect(s.items.map((i) => i.id)).toEqual([1, 2])
    expect(s.byId.get(2)?.name).toBe('화면 2')
    expect(s.templateVersion).toBe(1)
    expect(s.loaded).toBe(true)
    expect(store.getSnapshot()).toBe(s) // stable until something changes
  })

  it('optimistic edit shows immediately and survives an older echo', async () => {
    const { socket, store } = await setup([item({ id: 1, name: 'a', version: 4 })])
    const op = store.applyBatch({ edits: [{ itemId: 1, field: 'name', value: 'x' }] })
    expect(store.getSnapshot().items[0].name).toBe('x')
    expect(store.getSnapshot().pending.get('1|name')).toBe('x')
    expect(socket.batches()).toEqual([{ t: 'batch', op, project: P, batch: { edits: [{ itemId: 1, field: 'name', value: 'x' }] } }])

    socket.emit(itemsMsg([item({ id: 1, name: 'a', version: 4 })])) // someone else's older state
    expect(store.getSnapshot().items[0].name).toBe('x')

    socket.emit(itemsMsg([item({ id: 1, name: 'x', version: 5 })])) // our echo
    socket.emit(ack(op))
    const s = store.getSnapshot()
    expect(s.items[0].name).toBe('x')
    expect(s.items[0].version).toBe(5)
    expect(s.pending.size).toBe(0)
  })

  it('server items replace the base when version is greater or equal, never when lower', async () => {
    const { socket, store } = await setup([item({ id: 1, name: 'a', version: 4 })])
    socket.emit(itemsMsg([item({ id: 1, name: 'old', version: 3 })]))
    expect(store.getSnapshot().items[0].name).toBe('a')
    socket.emit(itemsMsg([item({ id: 1, name: 'same', version: 4 })]))
    expect(store.getSnapshot().items[0].name).toBe('same')
  })

  it('template fields are edited and shown through fields.<key>', async () => {
    const { store } = await setup([item({ id: 1, fields: { content: '전' } })])
    store.applyBatch({ edits: [{ itemId: 1, field: 'fields.content', value: '후' }] })
    expect(store.getSnapshot().items[0].fields).toEqual({ content: '후' })
  })

  it('an edit can show a local value different from the one it sends', async () => {
    const { socket, store } = await setup([item({ id: 1, bizId: 3 })])
    store.applyBatch({ edits: [{ itemId: 1, field: 'biz', value: 'MG', local: 4 }] })
    expect(store.getSnapshot().items[0].bizId).toBe(4)
    expect(socket.batches()[0].batch.edits).toEqual([{ itemId: 1, field: 'biz', value: 'MG' }])
  })

  it('rejected cell rolls back and is marked', async () => {
    vi.useFakeTimers()
    const { socket, store } = await setup([item({ id: 1, name: 'a' })])
    const op = store.applyBatch({ edits: [{ itemId: 1, field: 'name', value: 'x' }, { itemId: 1, field: 'status', value: '검토중' }] })
    socket.emit(ack(op, { rejected: [{ createIndex: null, itemId: 1, field: 'name', code: 'FORBIDDEN', message: '권한이 없습니다.' }] }))
    let s = store.getSnapshot()
    expect(s.items[0].name).toBe('a')
    expect(s.rejected.get('1|name')).toEqual({ code: 'FORBIDDEN', message: '권한이 없습니다.' })
    expect(s.rejected.has('1|status')).toBe(false)
    expect(s.pending.size).toBe(0)

    vi.advanceTimersByTime(7999)
    expect(store.getSnapshot().rejected.has('1|name')).toBe(true)
    vi.advanceTimersByTime(1)
    s = store.getSnapshot()
    expect(s.rejected.size).toBe(0)
  })

  it('maps temp ids from ack.createdIds', async () => {
    const { socket, store } = await setup([item({ id: 1 }), item({ id: 2 })])
    const op = store.applyBatch({ creates: [{ afterId: 1, values: { name: '새 화면' } }] })
    let s = store.getSnapshot()
    const temp = s.items[1]
    expect(temp.id).toBeLessThan(0)
    expect(temp.name).toBe('새 화면')
    expect(s.items.map((i) => i.id)).toEqual([1, temp.id, 2])
    expect(store.tempIdsOf(op)).toEqual([temp.id])
    expect(socket.batches()[0].batch.creates).toEqual([{ type: 'SCREEN', parentId: null, afterId: 1, values: { name: '새 화면' } }])

    // An edit of the new row before its ack waits for the real id.
    const op2 = store.applyBatch({ edits: [{ itemId: temp.id, field: 'fields.content', value: '내용' }] })
    expect(socket.batches()).toHaveLength(1)
    expect(store.getSnapshot().pending.get(`${temp.id}|fields.content`)).toBe('내용')

    // The sender's echo arrives before its ack.
    socket.emit(itemsMsg([item({ id: 50, name: '새 화면', sortKey: 'a1V' })]))
    socket.emit(ack(op, { createdIds: [50] }))
    s = store.getSnapshot()
    expect(s.items.map((i) => i.id)).toEqual([1, 50, 2])
    expect(s.byId.has(temp.id)).toBe(false)
    expect(s.pending.has(`${temp.id}|fields.content`)).toBe(false)
    expect(s.pending.get('50|fields.content')).toBe('내용')
    expect(s.items[1].fields.content).toBe('내용')
    expect(socket.batches()[1]).toEqual({ t: 'batch', op: op2, project: P, batch: { edits: [{ itemId: 50, field: 'fields.content', value: '내용' }] } })
  })

  it('an ack without an echo re-keys the temp row until the server sends it', async () => {
    const { socket, store } = await setup([item({ id: 1 })])
    const op = store.applyBatch({ creates: [{ values: { name: '끝' } }] })
    socket.emit(ack(op, { createdIds: [60] }))
    let s = store.getSnapshot()
    expect(s.items.map((i) => i.id)).toEqual([1, 60])
    expect(s.items[1].name).toBe('끝')
    socket.emit(itemsMsg([item({ id: 60, name: '끝', sortKey: 'a2', version: 1 })]))
    s = store.getSnapshot()
    expect(s.items.map((i) => i.id)).toEqual([1, 60])
    expect(s.items[1].sortKey).toBe('a2')
  })

  it('a rejected create drops its temp row and reports it', async () => {
    const { socket, store } = await setup([item({ id: 1 })])
    const op = store.applyBatch({ creates: [{ values: { name: '안 됨' } }] })
    socket.emit(ack(op, { createdIds: [null], rejected: [{ createIndex: 0, itemId: null, field: null, code: 'FORBIDDEN', message: '담당 업무가 없습니다' }] }))
    const s = store.getSnapshot()
    expect(s.items.map((i) => i.id)).toEqual([1])
    expect(s.notice).toMatchObject({ code: 'FORBIDDEN', message: '담당 업무가 없습니다' })
  })

  it('resends pending batches with the same op id after reconnect', async () => {
    const { socket, api, store } = await setup([item({ id: 1, name: 'a' })])
    const op = store.applyBatch({ edits: [{ itemId: 1, field: 'name', value: 'x' }] })
    socket.drop()
    const whileDown = store.applyBatch({ edits: [{ itemId: 1, field: 'status', value: '검토중' }] })
    expect(store.getSnapshot().items[0].name).toBe('x')
    socket.sent = []
    api.payload.items = [item({ id: 1, name: 'a', version: 1 })] // the first batch never reached the server
    socket.reopen()
    await flush()
    expect(socket.types()).toEqual(['sub', 'ping', 'batch', 'batch'])
    expect(socket.batches().map((b) => b.op)).toEqual([op, whileDown])
    expect(socket.batches()[0].batch).toEqual({ edits: [{ itemId: 1, field: 'name', value: 'x' }] })
    expect(api.calls).toHaveLength(2)
    expect(store.getSnapshot().items[0].name).toBe('x') // still pending over the refetched value
    socket.emit(ack(op))
    socket.emit(ack(whileDown))
    expect(store.getSnapshot().pending.size).toBe(0)
  })

  it('a batch acked on this connection is not sent again', async () => {
    const { socket, store } = await setup([item({ id: 1 })])
    const op = store.applyBatch({ edits: [{ itemId: 1, field: 'name', value: 'x' }] })
    socket.emit(ack(op))
    socket.drop()
    socket.sent = []
    socket.reopen()
    await flush()
    expect(socket.types()).toEqual(['sub', 'ping'])
  })

  it('an error with an op is final: rolled back, marked and never resent', async () => {
    vi.useFakeTimers()
    const { socket, store } = await setup([item({ id: 1, name: 'a' })])
    const op = store.applyBatch({ edits: [{ itemId: 1, field: 'name', value: 'x' }], creates: [{ values: { name: '새' } }] })
    socket.emit({ t: 'error', op, code: 'BATCH_TOO_LARGE', message: '한 번에 10,000칸까지 바꿀 수 있습니다.' })
    const s = store.getSnapshot()
    expect(s.items.map((i) => [i.id, i.name])).toEqual([[1, 'a']])
    expect(s.rejected.get('1|name')).toEqual({ code: 'BATCH_TOO_LARGE', message: '한 번에 10,000칸까지 바꿀 수 있습니다.' })
    expect(s.notice?.code).toBe('BATCH_TOO_LARGE')
    socket.drop()
    socket.sent = []
    socket.reopen()
    await vi.advanceTimersByTimeAsync(0)
    expect(socket.batches()).toHaveLength(0)
  })

  it('reload message refetches the list', async () => {
    const { socket, api, store } = await setup([item({ id: 1 })])
    api.payload.items = [item({ id: 1 }), item({ id: 7 })]
    socket.emit({ t: 'reload', project: P, type: 'SCREEN', parent: null })
    await flush()
    expect(api.calls).toHaveLength(2)
    expect(store.getSnapshot().items.map((i) => i.id)).toEqual([1, 7])
  })

  it('buffers list messages from sub until the REST payload lands, then replays them by version', async () => {
    const socket = new FakeSocket()
    socket.autoPong = false
    const api = new FakeApi([item({ id: 1, name: 'rest', version: 2 }), item({ id: 2, name: 'rest', version: 2 })])
    const store = new ListStore({ project: P, type: 'SCREEN', socket, api })
    api.holdNext()
    const loading = store.load()
    socket.emit(itemsMsg([item({ id: 1, name: 'before-sub-applied', version: 1 })])) // older than the payload
    socket.pong()
    await flush()
    expect(api.calls).toHaveLength(1)
    socket.emit(itemsMsg([item({ id: 2, name: 'newer', version: 3 })]))
    socket.emit(itemsMsg([item({ id: 9, name: 'created', sortKey: 'a5' })]))
    socket.emit(itemsMsg([], [9]))
    socket.emit({ t: 'links', added: [link(5, 'REQ_ITEM', 100, 2)], removed: [] })
    expect(store.getSnapshot().loaded).toBe(false)
    api.release()
    await loading
    const s = store.getSnapshot()
    expect(s.items.map((i) => [i.id, i.name])).toEqual([[1, 'rest'], [2, 'newer']])
    expect(s.links.map((l) => l.id)).toEqual([5])
  })

  it('a reload buffered during a load fetches once more', async () => {
    const socket = new FakeSocket()
    const api = new FakeApi([item({ id: 1 })])
    const store = new ListStore({ project: P, type: 'SCREEN', socket, api })
    api.holdNext()
    const loading = store.load()
    await flush()
    socket.emit({ t: 'reload', project: P, type: 'SCREEN', parent: null })
    api.payload.items = [item({ id: 1 }), item({ id: 2 })]
    api.release()
    await loading
    await flush()
    expect(api.calls).toHaveLength(2)
    expect(store.getSnapshot().items.map((i) => i.id)).toEqual([1, 2])
  })

  it('ignores messages for other lists', async () => {
    const { socket, store } = await setup([item({ id: 1 })])
    socket.emit(itemsMsg([item({ id: 2, type: 'PROGRAM' })], [], { type: 'PROGRAM' }))
    socket.emit({ t: 'items', project: 2, type: 'SCREEN', parent: null, by: 1, batchId: 'x', items: [item({ id: 3 })], deleted: [] })
    expect(store.getSnapshot().items.map((i) => i.id)).toEqual([1])
  })

  it('inserts live items by (sortKey, id) and drops deleted ones', async () => {
    const { socket, store } = await setup([item({ id: 1, sortKey: 'a1' }), item({ id: 2, sortKey: 'a3' })])
    socket.emit(itemsMsg([item({ id: 3, sortKey: 'a2' }), item({ id: 4, sortKey: 'a3' }), item({ id: 0, sortKey: 'a3' })]))
    expect(store.getSnapshot().items.map((i) => i.id)).toEqual([1, 3, 0, 2, 4])
    socket.emit(itemsMsg([item({ id: 1, sortKey: 'a4', version: 2 })], [3]))
    expect(store.getSnapshot().items.map((i) => i.id)).toEqual([0, 2, 4, 1])
  })

  it('a flat child list keeps the server parent grouping and inserts among siblings', async () => {
    const io = (id: number, parentId: number, sortKey: string) => item({ id, type: 'SCREEN_IO', parentId, sortKey })
    // Server order: parent 20 (sort key a0) first, then parent 10 — not by parent id.
    const { socket, store } = await setup([io(5, 20, 'a0'), io(6, 20, 'a2'), io(7, 10, 'a0'), io(8, 10, 'a1')], { type: 'SCREEN_IO' })
    socket.emit(itemsMsg([io(9, 20, 'a1'), io(11, 10, 'a5'), io(12, 30, 'a0')], [], { type: 'SCREEN_IO' }))
    expect(store.getSnapshot().items.map((i) => i.id)).toEqual([5, 9, 6, 7, 8, 11, 12])
  })

  it('a parent-scoped child list subscribes and loads with its parent', async () => {
    const { socket, api } = await setup([], { type: 'SCREEN_IO', parent: 20 })
    expect(socket.sent[0]).toEqual({ t: 'sub', project: P, type: 'SCREEN_IO', parent: 20 })
    expect(api.calls).toEqual([`/api/projects/${P}/items?type=SCREEN_IO&parent=20`])
  })

  it('applies link changes that touch this type', async () => {
    const { socket, store } = await setup([item({ id: 2 })], { links: [link(1, 'USES', 2, 300)] })
    socket.emit({ t: 'links', added: [link(2, 'REQ_ITEM', 100, 2), link(3, 'USES', 400, 500, 'PROGRAM', 'TABLE')], removed: [1] })
    expect(store.getSnapshot().links.map((l) => l.id)).toEqual([2])
  })

  it('a template message updates templateVersion', async () => {
    const { socket, store } = await setup([item({ id: 1 })])
    socket.emit({ t: 'template', project: P, type: 'SCREEN', version: 4 })
    socket.emit({ t: 'template', project: P, type: 'PROGRAM', version: 9 })
    expect(store.getSnapshot().templateVersion).toBe(4)
  })

  it('a pending delete hides the row until its ack, and comes back when refused', async () => {
    const { socket, store } = await setup([item({ id: 1 }), item({ id: 2 })])
    const op = store.applyBatch({ deletes: [2] })
    expect(store.getSnapshot().items.map((i) => i.id)).toEqual([1])
    socket.emit(ack(op, { rejected: [{ createIndex: null, itemId: 2, field: null, code: 'FORBIDDEN', message: '권한이 없습니다.' }] }))
    expect(store.getSnapshot().items.map((i) => i.id)).toEqual([1, 2])
  })

  it('subscribers are notified once per frame and dispose unsubscribes', async () => {
    const { socket, store } = await setup([item({ id: 1 })])
    const cb = vi.fn()
    const off = store.subscribe(cb)
    socket.emit(itemsMsg([item({ id: 1, name: '1', version: 2 })]))
    socket.emit(itemsMsg([item({ id: 1, name: '2', version: 3 })]))
    await new Promise((r) => setTimeout(r, 120))
    expect(cb).toHaveBeenCalledTimes(1)
    off()
    store.dispose()
    expect(socket.sent.at(-1)).toEqual({ t: 'unsub', project: P, type: 'SCREEN', parent: null })
  })

  it('loads over REST alone when the socket is not open yet, and syncs once it opens', async () => {
    vi.useFakeTimers()
    const socket = new FakeSocket()
    socket.state = 'connecting'
    const api = new FakeApi([item({ id: 1 })])
    const store = new ListStore({ project: P, type: 'SCREEN', socket, api })
    const loading = store.load()
    await vi.advanceTimersByTimeAsync(3000)
    await loading
    expect(store.getSnapshot().items).toHaveLength(1)
    expect(socket.sent).toEqual([])
    const op = store.applyBatch({ edits: [{ itemId: 1, field: 'name', value: 'x' }] })
    socket.reopen()
    await vi.advanceTimersByTimeAsync(0)
    expect(socket.types()).toEqual(['sub', 'ping', 'batch'])
    expect(socket.batches()[0].op).toBe(op)
  })

  it('the REST fallback never overwrites a load that started over the socket first', async () => {
    vi.useFakeTimers()
    const socket = new FakeSocket()
    socket.state = 'connecting'
    const api = new FakeApi([item({ id: 1, name: 'a', version: 1 })])
    const store = new ListStore({ project: P, type: 'SCREEN', socket, api })
    const loading = store.load()
    await vi.advanceTimersByTimeAsync(1900)
    api.holdNext() // the resync's GET is slow
    api.holdNext() // and so would be a fallback GET
    socket.reopen()
    await vi.advanceTimersByTimeAsync(500) // past the 2s open wait
    api.release()
    await vi.advanceTimersByTimeAsync(0)
    await loading
    expect(store.getSnapshot().live).toBe(true)
    socket.emit(itemsMsg([item({ id: 1, name: 'live', version: 2 })]))
    api.release() // a late fallback payload, had one been asked for
    await vi.advanceTimersByTimeAsync(3000)
    expect(store.getSnapshot().items[0].name).toBe('live')
    expect(api.calls).toHaveLength(1)
  })

  it('tracks every batch with the socket until it is answered', async () => {
    const { socket, store } = await setup([item({ id: 1 })])
    const a = store.applyBatch({ edits: [{ itemId: 1, field: 'name', value: 'x' }] })
    const b = store.applyBatch({ edits: [{ itemId: 1, field: 'code', value: 'y' }] })
    expect([...socket.tracked]).toEqual([a, b])
    socket.emit(ack(a))
    socket.emit({ t: 'error', op: b, code: 'BAD', message: '안 됩니다.' })
    expect(socket.tracked.size).toBe(0)
  })

  it('dispose hands every unanswered batch to the socket outbox with its op id', async () => {
    const { socket, store } = await setup([item({ id: 1 })])
    const sentHere = store.applyBatch({ edits: [{ itemId: 1, field: 'name', value: 'sent' }] })
    store.dispose()
    expect(socket.adopted).toEqual([
      { op: sentHere, project: P, batch: { edits: [{ itemId: 1, field: 'name', value: 'sent' }] }, tempIds: [], sent: true },
    ])

    const again = await setup([item({ id: 1 })])
    const sentBefore = again.store.applyBatch({ edits: [{ itemId: 1, field: 'name', value: 'lost ack' }] })
    again.socket.drop()
    const whileDown = again.store.applyBatch({ edits: [{ itemId: 1, field: 'name', value: 'down' }] })
    const create = again.store.applyBatch({ creates: [{ values: { name: '새' } }] })
    const [temp] = again.store.tempIdsOf(create)
    const held = again.store.applyBatch({ edits: [{ itemId: temp, field: 'code', value: 'S-9' }] })
    again.store.dispose()
    expect(again.socket.adopted).toEqual([
      { op: sentBefore, project: P, batch: { edits: [{ itemId: 1, field: 'name', value: 'lost ack' }] }, tempIds: [], sent: false },
      { op: whileDown, project: P, batch: { edits: [{ itemId: 1, field: 'name', value: 'down' }] }, tempIds: [], sent: false },
      { op: create, project: P, batch: { creates: [{ type: 'SCREEN', parentId: null, afterId: null, values: { name: '새' } }] }, tempIds: [temp], sent: false },
      { op: held, project: P, batch: { edits: [{ itemId: temp, field: 'code', value: 'S-9' }] }, tempIds: [], sent: false },
    ])
    expect(again.socket.tracked.size).toBe(0)
  })

  it('temp ids are unique across stores, so handed-over batches cannot collide', async () => {
    const one = await setup([])
    const two = await setup([])
    const [a] = one.store.tempIdsOf(one.store.applyBatch({ creates: [{}] }))
    const [b] = two.store.tempIdsOf(two.store.applyBatch({ creates: [{}] }))
    expect(a).toBeLessThan(0)
    expect(b).toBeLessThan(0)
    expect(a).not.toBe(b)
  })
})

function link(id: number, type: string, from: number, to: number, fromType = 'BA_REQ', toType = 'SCREEN'): LinkView {
  const ref = (rid: number, t: string) => ({ id: rid, type: t, code: `C${rid}`, name: null, origin: 'CURRENT', status: null, bizId: null })
  if (type === 'USES' && fromType === 'BA_REQ') return { id, type, from: ref(from, 'SCREEN'), to: ref(to, 'PROGRAM'), attrs: {} }
  return { id, type, from: ref(from, fromType), to: ref(to, toType), attrs: {} }
}
