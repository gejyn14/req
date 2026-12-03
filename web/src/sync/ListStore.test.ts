import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../api/http'
import type { ItemDto, LinkSet, ListPayload } from '../api/types'
import { ListStore, type ListSnapshot } from './ListStore'
import type { ClientMsg, ListKeyMsg, MsgOf, OutboxEntry, ServerMsg, SocketLike, SocketState } from './SyncSocket'

const P = 1
const LIST: ListKeyMsg = { project: P, type: 'SCREEN', parent: null }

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

  pendingFor(list: ListKeyMsg): OutboxEntry[] {
    return structuredClone(this.adopted.filter((e) => e.list.project === list.project && e.list.type === list.type && e.list.parent === list.parent))
  }

  pong(): void {
    this.barriers.shift()?.resolve()
  }

  /** Like SyncSocket: an answer to a handed-over op leaves the outbox before the handlers see it. */
  emit(m: ServerMsg): void {
    if ((m.t === 'ack' || m.t === 'error') && m.op) this.adopted = this.adopted.filter((e) => e.op !== m.op)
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

  constructor(items: ItemDto[], links: LinkSet = linkSet()) {
    this.payload = { templateVersion: 1, items, links: links.links, ends: links.ends, commentCounts: {}, attachmentCounts: {}, impactCounts: {} }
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

  /** Every POST, path and body. */
  posts: { path: string; body: unknown }[] = []
  /** What a POST answers, or throws. */
  postAnswer: (path: string, body: unknown) => unknown = () => ({})
  post = async <T,>(path: string, body?: unknown): Promise<T> => {
    this.posts.push({ path, body: structuredClone(body) })
    return this.postAnswer(path, body) as T
  }
}

function item(over: Partial<ItemDto> & { id: number }): ItemDto {
  return {
    type: 'SCREEN', code: `SCR-${over.id}`, name: `화면 ${over.id}`, bizId: 3, systemId: null, origin: 'CURRENT', ownerId: null, ownerIds: [],
    status: '작성중', parentId: null, sortKey: `a${over.id}`, fields: {}, version: 1, createdBy: 9, updatedBy: 9, updatedAt: '2026-11-24T00:00:00Z',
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

async function setup(items: ItemDto[], opts: { type?: string; parent?: number | null; links?: LinkSet } = {}) {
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
    const op = store.applyBatch({ edits: [{ itemId: 1, field: 'name', value: 'x' }] })!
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
    const op = store.applyBatch({ edits: [{ itemId: 1, field: 'name', value: 'x' }, { itemId: 1, field: 'status', value: '검토중' }] })!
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
    const op = store.applyBatch({ creates: [{ afterId: 1, values: { name: '새 화면' } }] })!
    let s = store.getSnapshot()
    const temp = s.items[1]
    expect(temp.id).toBeLessThan(0)
    expect(temp.name).toBe('새 화면')
    expect(s.items.map((i) => i.id)).toEqual([1, temp.id, 2])
    expect(store.tempIdsOf(op)).toEqual([temp.id])
    expect(socket.batches()[0].batch.creates).toEqual([{ type: 'SCREEN', parentId: null, afterId: 1, values: { name: '새 화면' } }])

    // An edit of the new row before its ack waits for the real id.
    const op2 = store.applyBatch({ edits: [{ itemId: temp.id, field: 'fields.content', value: '내용' }] })!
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
    const op = store.applyBatch({ creates: [{ values: { name: '끝' } }] })!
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
    const op = store.applyBatch({ creates: [{ values: { name: '안 됨' } }] })!
    socket.emit(ack(op, { createdIds: [null], rejected: [{ createIndex: 0, itemId: null, field: null, code: 'FORBIDDEN', message: '담당 업무가 없습니다' }] }))
    const s = store.getSnapshot()
    expect(s.items.map((i) => i.id)).toEqual([1])
    expect(s.notice).toMatchObject({ code: 'FORBIDDEN', message: '담당 업무가 없습니다' })
  })

  it('resends pending batches with the same op id after reconnect', async () => {
    const { socket, api, store } = await setup([item({ id: 1, name: 'a' })])
    const op = store.applyBatch({ edits: [{ itemId: 1, field: 'name', value: 'x' }] })!
    socket.drop()
    const whileDown = store.applyBatch({ edits: [{ itemId: 1, field: 'status', value: '검토중' }] })!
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
    const op = store.applyBatch({ edits: [{ itemId: 1, field: 'name', value: 'x' }] })!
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
    const op = store.applyBatch({ edits: [{ itemId: 1, field: 'name', value: 'x' }], creates: [{ values: { name: '새' } }] })!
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
    socket.emit(linksMsg([link(5, 'REQ_ITEM', 100, 2)]))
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
    const { socket, store } = await setup([item({ id: 2 })], { links: link(1, 'USES', 2, 300) })
    socket.emit(linksMsg([link(2, 'REQ_ITEM', 100, 2), link(3, 'USES', 400, 500, 'PROGRAM', 'TABLE')], [1]))
    expect(store.getSnapshot().links.map((l) => l.id)).toEqual([2])
    expect(store.getSnapshot().links[0].from).toEqual({ id: 100, type: 'BA_REQ', code: 'C100', name: null })
  })

  it('a template message updates templateVersion', async () => {
    const { socket, store } = await setup([item({ id: 1 })])
    socket.emit({ t: 'template', project: P, type: 'SCREEN', version: 4 })
    socket.emit({ t: 'template', project: P, type: 'PROGRAM', version: 9 })
    expect(store.getSnapshot().templateVersion).toBe(4)
  })

  it('a pending delete hides the row until its ack, and comes back when refused', async () => {
    const { socket, store } = await setup([item({ id: 1 }), item({ id: 2 })])
    const op = store.applyBatch({ deletes: [2] })!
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
    const op = store.applyBatch({ edits: [{ itemId: 1, field: 'name', value: 'x' }] })!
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
    const a = store.applyBatch({ edits: [{ itemId: 1, field: 'name', value: 'x' }] })!
    const b = store.applyBatch({ edits: [{ itemId: 1, field: 'code', value: 'y' }] })!
    expect([...socket.tracked]).toEqual([a, b])
    socket.emit(ack(a))
    socket.emit({ t: 'error', op: b, code: 'BAD', message: '안 됩니다.' })
    expect(socket.tracked.size).toBe(0)
  })

  it('dispose hands every unanswered batch to the socket outbox with its op id', async () => {
    const { socket, store } = await setup([item({ id: 1 })])
    const sentHere = store.applyBatch({ edits: [{ itemId: 1, field: 'name', value: 'sent' }] })!
    store.dispose()
    expect(socket.adopted).toEqual([
      { op: sentHere, project: P, list: LIST, batch: { edits: [{ itemId: 1, field: 'name', value: 'sent' }] }, tempIds: [], sent: true },
    ])

    const again = await setup([item({ id: 1 })])
    const sentBefore = again.store.applyBatch({ edits: [{ itemId: 1, field: 'name', value: 'lost ack' }] })!
    again.socket.drop()
    const whileDown = again.store.applyBatch({ edits: [{ itemId: 1, field: 'name', value: 'down' }] })!
    const create = again.store.applyBatch({ creates: [{ values: { name: '새' } }] })!
    const [temp] = again.store.tempIdsOf(create)
    const held = again.store.applyBatch({ edits: [{ itemId: temp, field: 'code', value: 'S-9' }] })!
    again.store.dispose()
    expect(again.socket.adopted).toEqual([
      { op: sentBefore, project: P, list: LIST, batch: { edits: [{ itemId: 1, field: 'name', value: 'lost ack' }] }, tempIds: [], sent: false },
      { op: whileDown, project: P, list: LIST, batch: { edits: [{ itemId: 1, field: 'name', value: 'down' }] }, tempIds: [], sent: false },
      { op: create, project: P, list: LIST, batch: { creates: [{ type: 'SCREEN', parentId: null, afterId: null, values: { name: '새' } }] }, tempIds: [temp], sent: false },
      { op: held, project: P, list: LIST, batch: { edits: [{ itemId: temp, field: 'code', value: 'S-9' }] }, tempIds: [], sent: false },
    ])
    expect(again.socket.tracked.size).toBe(0)
  })

  it('an edit showing another value than it sends keeps that value for the outbox', async () => {
    const { socket, store } = await setup([item({ id: 1 })])
    const op = store.applyBatch({ edits: [{ itemId: 1, field: 'biz', value: 'MG', local: 4 }, { itemId: 1, field: 'name', value: ' x ', local: 'x' }] })!
    store.dispose()
    expect(socket.adopted[0]).toEqual({
      op, project: P, list: LIST, batch: { edits: [{ itemId: 1, field: 'biz', value: 'MG' }, { itemId: 1, field: 'name', value: ' x ' }] },
      tempIds: [], sent: true, locals: { '1|biz': 4, '1|name': 'x' },
    })
  })

  // ---- carried from Task 8's review

  it('a batch waiting for a temp id holds back every later batch, so an older value never reaches the server last', async () => {
    const { socket, store } = await setup([item({ id: 1, name: 'a' })])
    const create = store.applyBatch({ creates: [{ values: { name: '새' } }] })!
    const [temp] = store.tempIdsOf(create)
    const held = store.applyBatch({ edits: [{ itemId: temp, field: 'name', value: 'x' }, { itemId: 1, field: 'name', value: 'old' }] })!
    const later = store.applyBatch({ edits: [{ itemId: 1, field: 'name', value: 'new' }] })!
    expect(socket.batches().map((b) => b.op)).toEqual([create])
    socket.emit(itemsMsg([item({ id: 50, name: '새', sortKey: 'a2' })]))
    socket.emit(ack(create, { createdIds: [50] }))
    expect(socket.batches().map((b) => b.op)).toEqual([create, held, later])
    expect(socket.batches()[1].batch.edits?.[0].itemId).toBe(50)
  })

  it('after a refused create, the batches that waited for it go out without it', async () => {
    const { socket, store } = await setup([item({ id: 1 })])
    const create = store.applyBatch({ creates: [{ values: { name: '새' } }] })!
    const [temp] = store.tempIdsOf(create)
    const mixed = store.applyBatch({ edits: [{ itemId: temp, field: 'name', value: 'x' }, { itemId: 1, field: 'name', value: 'y' }] })!
    socket.emit({ t: 'error', op: create, code: 'FORBIDDEN', message: '권한이 없습니다.' })
    expect(socket.batches().map((b) => [b.op, b.batch])).toEqual([
      [create, { creates: [{ type: 'SCREEN', parentId: null, afterId: null, values: { name: '새' } }] }],
      [mixed, { edits: [{ itemId: 1, field: 'name', value: 'y' }] }],
    ])
  })

  it('a batch naming a temp id the store never made or already mapped does not block the queue', async () => {
    const { socket, store } = await setup([item({ id: 1 })])
    const create = store.applyBatch({ creates: [{ values: { name: '새' } }] })!
    const [temp] = store.tempIdsOf(create)
    socket.emit(ack(create, { createdIds: [50] }))
    const late = store.applyBatch({ edits: [{ itemId: temp, field: 'name', value: 'x' }], deletes: [-999_999] })!
    const next = store.applyBatch({ edits: [{ itemId: 1, field: 'name', value: 'y' }] })!
    expect(socket.batches().map((b) => [b.op, b.batch])).toEqual([
      [create, expect.anything()],
      [late, { edits: [{ itemId: 50, field: 'name', value: 'x' }] }],
      [next, { edits: [{ itemId: 1, field: 'name', value: 'y' }] }],
    ])
  })

  it('dispose applies an ack parked behind a refetch before handing batches over', async () => {
    const { socket, api, store } = await setup([item({ id: 1 })])
    const edit = store.applyBatch({ edits: [{ itemId: 1, field: 'name', value: 'y' }] })!
    const create = store.applyBatch({ creates: [{ values: { name: '새' } }] })!
    const [temp] = store.tempIdsOf(create)
    const onTemp = store.applyBatch({ edits: [{ itemId: temp, field: 'code', value: 'S-9' }] })!
    api.holdNext()
    socket.emit({ t: 'reload', project: P, type: 'SCREEN', parent: null })
    socket.emit(ack(edit))
    socket.emit(ack(create, { createdIds: [50] }))
    store.dispose()
    expect(socket.adopted).toEqual([
      { op: onTemp, project: P, list: LIST, batch: { edits: [{ itemId: 50, field: 'code', value: 'S-9' }] }, tempIds: [], sent: true },
    ])
    expect([...socket.tracked]).toEqual([])
    api.release()
  })

  it('an edit made on a disposed store goes to the outbox instead of being tracked forever', async () => {
    const { socket, store } = await setup([item({ id: 1 })])
    const create = store.applyBatch({ creates: [{ values: { name: '새' } }] })!
    const [temp] = store.tempIdsOf(create)
    socket.emit(ack(create, { createdIds: [50] }))
    store.dispose()
    const late = store.applyBatch({ edits: [{ itemId: temp, field: 'name', value: 'late' }, { itemId: 1, field: 'name', value: 'too' }] })!
    expect(socket.tracked.size).toBe(0)
    expect(socket.adopted).toEqual([
      { op: late, project: P, list: LIST, batch: { edits: [{ itemId: 50, field: 'name', value: 'late' }, { itemId: 1, field: 'name', value: 'too' }] }, tempIds: [], sent: false },
    ])
    expect(store.getSnapshot().pending.size).toBe(0)
  })

  it('a new store shows the edits and deletes still in the outbox for its list until they are answered', async () => {
    const first = await setup([item({ id: 1, name: 'a', bizId: 3 }), item({ id: 2 })])
    const op = first.store.applyBatch({ edits: [{ itemId: 1, field: 'name', value: 'x' }, { itemId: 1, field: 'biz', value: 'MG', local: 4 }], deletes: [2] })!
    first.store.dispose() // the user went to another list before the ack
    first.socket.adopted.push({ op: 'other-list', project: P, list: { project: P, type: 'PROGRAM', parent: null }, batch: { edits: [{ itemId: 1, field: 'name', value: 'no' }] }, tempIds: [], sent: true })

    const second = new ListStore({ project: P, type: 'SCREEN', socket: first.socket, api: first.api })
    await second.load()
    let s = second.getSnapshot()
    expect(s.items.map((i) => [i.id, i.name, i.bizId])).toEqual([[1, 'x', 4]])
    expect([...s.pending.keys()]).toEqual(['1|name', '1|biz'])

    first.socket.emit(itemsMsg([item({ id: 1, name: 'x', bizId: 4, version: 2 })], [2]))
    first.socket.emit(ack(op))
    s = second.getSnapshot()
    expect(s.items.map((i) => [i.id, i.name, i.bizId])).toEqual([[1, 'x', 4]])
    expect(s.pending.size).toBe(0)
  })

  it('a new store shows rows created offline that are still in the outbox, and each becomes one real row', async () => {
    vi.useFakeTimers()
    const first = await setup([item({ id: 1 }), item({ id: 2 })])
    first.socket.drop()
    const create = first.store.applyBatch({ creates: [{ afterId: 1, values: { name: '새' } }] })!
    const [temp] = first.store.tempIdsOf(create)
    const edit = first.store.applyBatch({ edits: [{ itemId: temp, field: 'code', value: 'S-9' }] })!
    first.store.dispose() // the user left the list while offline

    const second = new ListStore({ project: P, type: 'SCREEN', socket: first.socket, api: first.api })
    const loading = second.load()
    await vi.advanceTimersByTimeAsync(3000) // REST alone while the socket is down
    await loading
    const rows = () => second.getSnapshot().items.map((i) => [i.id, i.name, i.code])
    expect(rows()).toEqual([[1, '화면 1', 'SCR-1'], [temp, '새', 'S-9'], [2, '화면 2', 'SCR-2']])

    first.socket.reopen() // the store syncs again; the socket's outbox sends the create
    await vi.advanceTimersByTimeAsync(0)
    expect(rows()).toEqual([[1, '화면 1', 'SCR-1'], [temp, '새', 'S-9'], [2, '화면 2', 'SCR-2']])
    // Echo first, then the ack. The real SyncSocket rewrites the held edit to the real id; this fake leaves it on the temp id.
    first.socket.emit(itemsMsg([item({ id: 50, name: '새', code: 'SCR-50', sortKey: 'a1m' })]))
    first.socket.emit(ack(create, { createdIds: [50] }))
    expect(rows()).toEqual([[1, '화면 1', 'SCR-1'], [50, '새', 'S-9'], [2, '화면 2', 'SCR-2']])
    expect([...second.getSnapshot().pending.keys()]).toEqual(['50|code'])

    first.socket.emit(itemsMsg([item({ id: 50, name: '새', code: 'S-9', sortKey: 'a1m', version: 2 })]))
    first.socket.emit(ack(edit))
    expect(rows()).toEqual([[1, '화면 1', 'SCR-1'], [50, '새', 'S-9'], [2, '화면 2', 'SCR-2']])
    expect(second.getSnapshot().pending.size).toBe(0)
  })

  it('an edit made in the new store on an outbox row waits for its real id instead of being dropped', async () => {
    const first = await setup([item({ id: 1 })])
    first.socket.drop()
    const create = first.store.applyBatch({ creates: [{ values: { name: '새' } }] })!
    const [temp] = first.store.tempIdsOf(create)
    first.store.dispose()
    first.socket.reopen()
    const second = new ListStore({ project: P, type: 'SCREEN', socket: first.socket, api: first.api })
    await second.load()
    first.socket.sent = []
    const mine = second.applyBatch({ edits: [{ itemId: temp, field: 'name', value: '고침' }] })!
    expect(second.getSnapshot().byId.get(temp)?.name).toBe('고침')
    expect(first.socket.batches()).toEqual([])
    first.socket.emit(itemsMsg([item({ id: 50, name: '새', sortKey: 'b' })]))
    first.socket.emit(ack(create, { createdIds: [50] }))
    expect(first.socket.batches()).toEqual([{ t: 'batch', op: mine, project: P, batch: { edits: [{ itemId: 50, field: 'name', value: '고침' }] } }])
    expect(second.getSnapshot().items.map((i) => [i.id, i.name])).toEqual([[1, '화면 1'], [50, '고침']])
  })

  it('a refused outbox create takes its row away in the new store', async () => {
    const first = await setup([item({ id: 1 })])
    first.socket.drop()
    const create = first.store.applyBatch({ creates: [{ values: { name: '새' } }] })!
    first.store.dispose()
    first.socket.reopen()
    const second = new ListStore({ project: P, type: 'SCREEN', socket: first.socket, api: first.api })
    await second.load()
    expect(second.getSnapshot().items).toHaveLength(2)
    first.socket.emit({ t: 'error', op: create, code: 'FORBIDDEN', message: '권한이 없습니다.' })
    expect(second.getSnapshot().items.map((i) => i.id)).toEqual([1])
  })

  it('a new store shows a move still in the outbox in the order', async () => {
    const first = await setup([item({ id: 1 }), item({ id: 2 }), item({ id: 3 })])
    first.socket.drop()
    const op = first.store.applyBatch({ moves: [{ itemId: 3, afterId: null }] })!
    first.store.dispose()
    first.socket.reopen()
    const second = new ListStore({ project: P, type: 'SCREEN', socket: first.socket, api: first.api })
    await second.load()
    const ids = () => second.getSnapshot().items.map((i) => i.id)
    expect(ids()).toEqual([3, 1, 2])
    first.socket.emit(itemsMsg([item({ id: 3, sortKey: 'a0', version: 2 })]))
    first.socket.emit(ack(op))
    expect(ids()).toEqual([3, 1, 2])
  })

  it('outbox edits answered while the new store loads are not shown over the payload', async () => {
    const first = await setup([item({ id: 1, name: 'a' })])
    const op = first.store.applyBatch({ edits: [{ itemId: 1, field: 'name', value: 'x' }] })!
    first.store.dispose()
    const second = new ListStore({ project: P, type: 'SCREEN', socket: first.socket, api: first.api })
    first.socket.autoPong = false
    const loading = second.load()
    first.socket.emit(ack(op)) // answered before the sub's barrier: the payload already has it
    first.api.payload.items = [item({ id: 1, name: 'x', version: 2 })]
    first.socket.pong()
    await loading
    expect(second.getSnapshot().items[0].name).toBe('x')
    expect(second.getSnapshot().pending.size).toBe(0)
  })

  // ---- decision 6: a paste of more than 500 rows makes the server send the sender `reload` instead of `items`

  describe('a paste big enough for a reload', () => {
    const N = 600
    const old = [item({ id: 1, name: 'old' }), item({ id: 2, name: 'old' }), item({ id: 3, name: 'old' })]
    const saved = () => [
      ...old.map((it) => ({ ...it, name: 'new', version: 2 })),
      ...Array.from({ length: N }, (_, i) => item({ id: 100 + i, name: `p${i}`, sortKey: `b${String(i).padStart(4, '0')}` })),
    ]

    async function pasteBig() {
      const t = await setup(old)
      const op = t.store.applyBatch({
        edits: old.map((it) => ({ itemId: it.id, field: 'name', value: 'new' })),
        creates: Array.from({ length: N }, (_, i) => ({ afterId: 3, values: { name: `p${i}` } })),
      })!
      const createdIds = t.store.tempIdsOf(op).map((_, i) => 100 + i)
      const seen: ListSnapshot[] = []
      t.store.subscribe(() => seen.push(t.store.getSnapshot()))
      t.api.payload.items = saved()
      return { ...t, op, createdIds, seen }
    }

    /** Every snapshot shows the pasted values, one row per pasted row, and never an old value or a duplicate. */
    function expectNoFlash(seen: ListSnapshot[]) {
      for (const s of seen) {
        expect(s.items).toHaveLength(3 + N)
        expect(s.items.slice(0, 3).map((i) => i.name)).toEqual(['new', 'new', 'new'])
        expect(new Set(s.items.map((i) => i.name)).size).toBe(1 + N)
      }
    }

    it('keeps the pending cells shown until the ack, which arrives while the list is refetched', async () => {
      const { socket, api, store, op, createdIds, seen } = await pasteBig()
      api.holdNext()
      socket.emit({ t: 'reload', project: P, type: 'SCREEN', parent: null })
      socket.emit(ack(op, { createdIds }))
      seen.push(store.getSnapshot())
      expect(store.getSnapshot().pending.size).toBe(3)
      api.release()
      await flush()
      await new Promise((r) => setTimeout(r, 60))
      const s = store.getSnapshot()
      expect(s.items.map((i) => i.id)).toEqual([1, 2, 3, ...createdIds])
      expect(s.pending.size).toBe(0)
      expectNoFlash([...seen, s])
    })

    it('waits for the ack in flight when the refetched list comes back first', async () => {
      const { socket, api, store, op, createdIds, seen } = await pasteBig()
      socket.autoPong = false
      socket.emit({ t: 'reload', project: P, type: 'SCREEN', parent: null })
      await flush() // the payload is in; the ack is not
      await new Promise((r) => setTimeout(r, 60))
      expect(api.calls).toHaveLength(2)
      seen.push(store.getSnapshot())
      socket.emit(ack(op, { createdIds }))
      socket.pong()
      await flush()
      await new Promise((r) => setTimeout(r, 60))
      const s = store.getSnapshot()
      expect(s.items.map((i) => i.id)).toEqual([1, 2, 3, ...createdIds])
      expect(s.pending.size).toBe(0)
      expectNoFlash([...seen, s])
    })
  })

  // ---- what the grid's undo needs

  it('reports temp ids as they map or drop, and each op once it is answered', async () => {
    const { socket, store } = await setup([item({ id: 1 })])
    const mapped: [number, number | null][] = []
    const settled: string[] = []
    store.onTempMapped((t, r) => mapped.push([t, r]))
    const off = store.onSettled((op) => settled.push(op))
    const a = store.applyBatch({ creates: [{ values: { name: 'a' } }, { values: { name: 'b' } }] })!
    const [ta, tb] = store.tempIdsOf(a)
    socket.emit(itemsMsg([item({ id: 50, sortKey: 'a2' })]))
    socket.emit(ack(a, { createdIds: [50, null], rejected: [{ createIndex: 1, itemId: null, field: null, code: 'FORBIDDEN', message: '권한이 없습니다.' }] }))
    expect(mapped).toEqual([[ta, 50], [tb, null]])
    const b = store.applyBatch({ edits: [{ itemId: 1, field: 'name', value: 'x' }] })!
    socket.emit({ t: 'error', op: b, code: 'BAD', message: '안 됩니다.' })
    expect(settled).toEqual([a, b])
    off()
    socket.emit(ack(store.applyBatch({ edits: [{ itemId: 1, field: 'name', value: 'z' }] })!))
    expect(settled).toHaveLength(2)
  })

  it('says how many cells of an answered op the server refused, and why', async () => {
    const { socket, store } = await setup([item({ id: 1 }), item({ id: 2 })])
    const counts: [string, number, readonly string[]][] = []
    store.onSettled((op, refused, codes) => counts.push([op, refused, codes]))
    const edits = [{ itemId: 1, field: 'name', value: 'a' }, { itemId: 2, field: 'name', value: 'b' }, { itemId: 2, field: 'code', value: 'X' }]
    const a = store.applyBatch({ edits })!
    socket.emit(ack(a, { rejected: [
      { createIndex: null, itemId: 2, field: 'name', code: 'FORBIDDEN', message: '권한이 없습니다.' },
      { createIndex: null, itemId: 2, field: 'code', code: 'DUPLICATE_CODE', message: '이미 있는 코드입니다.' },
    ] }))
    const b = store.applyBatch({ edits })!
    socket.emit({ t: 'error', op: b, code: 'BATCH_TOO_LARGE', message: '너무 큽니다.' })
    const c = store.applyBatch({ edits: [edits[0]] })!
    socket.emit(ack(c))
    expect(counts).toEqual([[a, 2, ['FORBIDDEN', 'DUPLICATE_CODE']], [b, 3, Array(3).fill('BATCH_TOO_LARGE')], [c, 0, []]])
  })

  it('serverValue is the stored value under a pending edit', async () => {
    const { store } = await setup([item({ id: 1, name: 'a', fields: { due: '2026-11-24' } })])
    store.applyBatch({ edits: [{ itemId: 1, field: 'name', value: 'x' }] })
    expect(store.getSnapshot().byId.get(1)?.name).toBe('x')
    expect(store.serverValue(1, 'name')).toBe('a')
    expect(store.serverValue(1, 'fields.due')).toBe('2026-11-24')
    expect(store.serverValue(9, 'name')).toBeUndefined()
  })

  it('a pending move shows at once, after its anchor or first among its siblings', async () => {
    const { socket, store } = await setup([item({ id: 1 }), item({ id: 2 }), item({ id: 3 }), item({ id: 4 })])
    const op = store.applyBatch({ moves: [{ itemId: 3, afterId: null }, { itemId: 4, afterId: 3 }] })!
    expect(store.getSnapshot().items.map((i) => i.id)).toEqual([3, 4, 1, 2])
    socket.emit(itemsMsg([item({ id: 3, sortKey: 'a0', version: 2 }), item({ id: 4, sortKey: 'a0V', version: 2 })]))
    socket.emit(ack(op))
    expect(store.getSnapshot().items.map((i) => i.id)).toEqual([3, 4, 1, 2])
    store.applyBatch({ moves: [{ itemId: 3, afterId: 2 }] })
    expect(store.getSnapshot().items.map((i) => i.id)).toEqual([4, 1, 2, 3])
  })

  it('comment counts come with the list; a comments message replaces one item\'s and leaves the rest alone', async () => {
    const socket = new FakeSocket()
    const api = new FakeApi([item({ id: 1 }), item({ id: 2 })])
    api.payload.commentCounts = { 1: { 'fields.content': 1, _row: 2 } }
    const store = new ListStore({ project: P, type: 'SCREEN', socket, api })
    await store.load()
    const s0 = store.getSnapshot()
    expect(s0.commentCounts.get(1)).toEqual({ 'fields.content': 1, _row: 2 })
    expect(s0.commentCounts.has(2)).toBe(false)

    socket.emit({ t: 'comments', project: P, type: 'SCREEN', item: 2, counts: { name: 1 } })
    const s1 = store.getSnapshot()
    expect(s1.commentCounts).not.toBe(s0.commentCounts) // a new map: the grid draws again
    expect(s1.commentCounts.get(2)).toEqual({ name: 1 })
    expect(s1.commentCounts.get(1)).toBe(s0.commentCounts.get(1))

    socket.emit({ t: 'comments', project: P, type: 'SCREEN', item: 1, counts: {} })
    expect(store.getSnapshot().commentCounts.has(1)).toBe(false)
    socket.emit({ t: 'comments', project: P, type: 'PROGRAM', item: 2, counts: {} })
    socket.emit({ t: 'comments', project: 2, type: 'SCREEN', item: 2, counts: {} })
    expect(store.getSnapshot().commentCounts.get(2)).toEqual({ name: 1 })
  })

  it('a comments message with the counts the store holds (a reply, an edit) changes nothing; watchers hear every one', async () => {
    const socket = new FakeSocket()
    const api = new FakeApi([item({ id: 1 }), item({ id: 2 })])
    api.payload.commentCounts = { 1: { name: 1 } }
    const store = new ListStore({ project: P, type: 'SCREEN', socket, api })
    await store.load()
    const heard: number[] = []
    const off = store.watchComments((id) => heard.push(id))
    await new Promise((r) => setTimeout(r, 120)) // the load's own notification
    const notified = vi.fn()
    store.subscribe(notified)
    const s0 = store.getSnapshot()
    socket.emit({ t: 'comments', project: P, type: 'SCREEN', item: 1, counts: { name: 1 } })
    socket.emit({ t: 'comments', project: P, type: 'SCREEN', item: 2, counts: {} })
    await new Promise((r) => setTimeout(r, 120))
    expect(store.getSnapshot()).toBe(s0)
    expect(notified).not.toHaveBeenCalled()
    expect(heard).toEqual([1, 2])

    socket.emit({ t: 'comments', project: P, type: 'SCREEN', item: 1, counts: { name: 1, _row: 1 } })
    expect(store.getSnapshot().commentCounts.get(1)).toEqual({ name: 1, _row: 1 })
    await new Promise((r) => setTimeout(r, 120))
    expect(notified).toHaveBeenCalledTimes(1)
    socket.emit({ t: 'comments', project: P, type: 'PROGRAM', item: 1, counts: {} }) // not this list's
    off()
    socket.emit({ t: 'comments', project: P, type: 'SCREEN', item: 2, counts: {} })
    expect(heard).toEqual([1, 2, 1])
  })

  it('a comments message arriving while the list loads is applied over the payload', async () => {
    const socket = new FakeSocket()
    const api = new FakeApi([item({ id: 1 })])
    api.holdNext()
    const store = new ListStore({ project: P, type: 'SCREEN', socket, api })
    const loading = store.load()
    await flush()
    socket.emit({ t: 'comments', project: P, type: 'SCREEN', item: 1, counts: { _row: 1 } })
    api.release()
    await loading
    expect(store.getSnapshot().commentCounts.get(1)).toEqual({ _row: 1 })
  })

  it('attachment counts come with the list; an attachments message replaces one item\'s, a count it holds changes nothing', async () => {
    const socket = new FakeSocket()
    const api = new FakeApi([item({ id: 1 }), item({ id: 2 })])
    api.payload.attachmentCounts = { 1: 2 }
    const store = new ListStore({ project: P, type: 'SCREEN', socket, api })
    await store.load()
    const heard: number[] = []
    const off = store.watchAttachments((id) => heard.push(id))
    await new Promise((r) => setTimeout(r, 120)) // the load's own notification
    const notified = vi.fn()
    store.subscribe(notified)
    const s0 = store.getSnapshot()
    expect(s0.attachmentCounts.get(1)).toBe(2)
    expect(s0.attachmentCounts.has(2)).toBe(false)

    socket.emit({ t: 'attachments', project: P, type: 'SCREEN', item: 1, count: 2 }) // as it was
    socket.emit({ t: 'attachments', project: P, type: 'SCREEN', item: 2, count: 0 })
    await new Promise((r) => setTimeout(r, 120))
    expect(store.getSnapshot()).toBe(s0)
    expect(notified).not.toHaveBeenCalled()
    expect(heard).toEqual([1, 2])

    socket.emit({ t: 'attachments', project: P, type: 'SCREEN', item: 2, count: 1 })
    const s1 = store.getSnapshot()
    expect(s1.attachmentCounts).not.toBe(s0.attachmentCounts) // a new map: the rows that show it draw again
    expect(s1.attachmentCounts.get(2)).toBe(1)
    expect(s1.attachmentCounts.get(1)).toBe(2)
    expect(s1.commentCounts).toBe(s0.commentCounts)
    await new Promise((r) => setTimeout(r, 120))
    expect(notified).toHaveBeenCalledTimes(1)

    socket.emit({ t: 'attachments', project: P, type: 'SCREEN', item: 1, count: 0 })
    expect(store.getSnapshot().attachmentCounts.has(1)).toBe(false)
    socket.emit({ t: 'attachments', project: P, type: 'PROGRAM', item: 2, count: 5 }) // not this list's
    socket.emit({ t: 'attachments', project: 2, type: 'SCREEN', item: 2, count: 5 })
    expect(store.getSnapshot().attachmentCounts.get(2)).toBe(1)
    off()
    socket.emit({ t: 'attachments', project: P, type: 'SCREEN', item: 2, count: 3 })
    expect(heard).toEqual([1, 2, 2, 1])
  })

  it('a flow message tells the watchers of its list which item\'s round changed, and leaves the snapshot alone', async () => {
    const socket = new FakeSocket()
    const store = new ListStore({ project: P, type: 'BA_REQ', socket, api: new FakeApi([item({ id: 1, type: 'BA_REQ' })]) })
    await store.load()
    await new Promise((r) => setTimeout(r, 120))
    const heard: number[] = []
    const off = store.watchFlow((id) => heard.push(id))
    const notified = vi.fn()
    store.subscribe(notified)
    const s0 = store.getSnapshot()

    socket.emit({ t: 'flow', project: P, type: 'BA_REQ', item: 1 })
    socket.emit({ t: 'flow', project: P, type: 'BIZ_REQ', item: 1 }) // not this list's
    socket.emit({ t: 'flow', project: 2, type: 'BA_REQ', item: 1 })
    await new Promise((r) => setTimeout(r, 120))
    expect(heard).toEqual([1])
    expect(store.getSnapshot()).toBe(s0)
    expect(notified).not.toHaveBeenCalled()
    off()
    socket.emit({ t: 'flow', project: P, type: 'BA_REQ', item: 1 })
    expect(heard).toEqual([1])
  })

  it('영향확인 counts come with the list; an impact message replaces its ids\' counts and tells the flow watchers of each', async () => {
    const socket = new FakeSocket()
    const api = new FakeApi([item({ id: 1, type: 'PROGRAM' }), item({ id: 2, type: 'PROGRAM' }), item({ id: 3, type: 'PROGRAM' })])
    api.payload.impactCounts = { 1: 2 }
    const store = new ListStore({ project: P, type: 'PROGRAM', socket, api })
    await store.load()
    await new Promise((r) => setTimeout(r, 120))
    const heard: number[] = []
    const off = store.watchFlow((id) => heard.push(id))
    const notified = vi.fn()
    store.subscribe(notified)
    const s0 = store.getSnapshot()
    expect([...s0.impactCounts]).toEqual([[1, 2]])

    socket.emit({ t: 'impact', project: P, type: 'PROGRAM', counts: { 1: 2, 3: 0 } }) // as they were
    await new Promise((r) => setTimeout(r, 120))
    expect(store.getSnapshot()).toBe(s0)
    expect(notified).not.toHaveBeenCalled()
    expect(heard).toEqual([1, 3]) // a refreshed flag changes the reasons, not the count

    socket.emit({ t: 'impact', project: P, type: 'PROGRAM', counts: { 1: 0, 2: 1 } })
    const s1 = store.getSnapshot()
    expect(s1.impactCounts).not.toBe(s0.impactCounts)
    expect([...s1.impactCounts]).toEqual([[2, 1]])
    expect(s1.attachmentCounts).toBe(s0.attachmentCounts)
    expect(heard).toEqual([1, 3, 1, 2])
    await new Promise((r) => setTimeout(r, 120))
    expect(notified).toHaveBeenCalledTimes(1)

    socket.emit({ t: 'impact', project: P, type: 'SCREEN', counts: { 2: 5 } }) // not this list's
    socket.emit({ t: 'impact', project: 2, type: 'PROGRAM', counts: { 2: 5 } })
    expect([...store.getSnapshot().impactCounts]).toEqual([[2, 1]])
    off()
  })

  it('현행 분석 marks come with the list; an analysis message replaces the marks of its ids, a same one changes nothing', async () => {
    const socket = new FakeSocket()
    const api = new FakeApi([item({ id: 1 }), item({ id: 2 }), item({ id: 3 })])
    api.payload.analysis = { unreviewed: [1, 3], proposals: { 2: { 'fields.content': '새 내용' } } }
    const store = new ListStore({ project: P, type: 'SCREEN', socket, api })
    await store.load()
    await new Promise((r) => setTimeout(r, 120))
    const s0 = store.getSnapshot()
    expect([...s0.analysis]).toEqual([
      [1, { unreviewed: true, proposals: {} }], [3, { unreviewed: true, proposals: {} }],
      [2, { unreviewed: false, proposals: { 'fields.content': '새 내용' } }],
    ])

    socket.emit({ t: 'analysis', project: P, type: 'SCREEN', marks: { 1: { unreviewed: true, proposals: {} } } }) // as it was
    expect(store.getSnapshot()).toBe(s0)

    // 검토 완료 of 1, the proposal of 2 applied
    socket.emit({ t: 'analysis', project: P, type: 'SCREEN', marks: { 1: { unreviewed: false, proposals: {} }, 2: { unreviewed: false, proposals: {} } } })
    const s1 = store.getSnapshot()
    expect([...s1.analysis]).toEqual([[3, { unreviewed: true, proposals: {} }]])
    expect(s1.impactCounts).toBe(s0.impactCounts)

    socket.emit({ t: 'analysis', project: P, type: 'PROGRAM', marks: { 2: { unreviewed: true, proposals: {} } } }) // not this list's
    socket.emit({ t: 'analysis', project: 2, type: 'SCREEN', marks: { 2: { unreviewed: true, proposals: {} } } })
    expect([...store.getSnapshot().analysis]).toEqual([[3, { unreviewed: true, proposals: {} }]])
  })

  it('an attachments message arriving while the list loads is applied over the payload', async () => {
    const socket = new FakeSocket()
    const api = new FakeApi([item({ id: 1 })])
    api.holdNext()
    const store = new ListStore({ project: P, type: 'SCREEN', socket, api })
    const loading = store.load()
    await flush()
    socket.emit({ t: 'attachments', project: P, type: 'SCREEN', item: 1, count: 4 })
    api.release()
    await loading
    expect(store.getSnapshot().attachmentCounts.get(1)).toBe(4)
  })

  it('temp ids are unique across stores, so handed-over batches cannot collide', async () => {
    const one = await setup([])
    const two = await setup([])
    const [a] = one.store.tempIdsOf(one.store.applyBatch({ creates: [{}] })!)
    const [b] = two.store.tempIdsOf(two.store.applyBatch({ creates: [{}] })!)
    expect(a).toBeLessThan(0)
    expect(b).toBeLessThan(0)
    expect(a).not.toBe(b)
  })
})

describe('ListStore settling', () => {
  it('a refused restore marks the code cell, and the snapshot shows it to the settle callback', async () => {
    const { socket, store } = await setup([item({ id: 1 })])
    const seen: (string | undefined)[] = []
    store.onSettled(() => seen.push(store.getSnapshot().rejected.get('9|code')?.message))
    const op = store.applyBatch({ restores: [9] })!
    store.getSnapshot() // the list drew it: cached until the answer
    socket.emit(ack(op, { rejected: [{ createIndex: null, itemId: 9, field: 'code', code: 'DUPLICATE_CODE', message: '이미 있는 코드입니다: X' }] }))
    expect(seen).toEqual(['이미 있는 코드입니다: X'])
  })
})

describe('ListStore for one item (the item page, a detail panel outside its list)', () => {
  /** REST by path: a value, or an error to throw. */
  function routes(r: Record<string, unknown>) {
    const calls: string[] = []
    return {
      calls,
      get: async <T,>(path: string): Promise<T> => {
        calls.push(path)
        const v = r[path]
        if (v instanceof Error) throw v
        if (v === undefined) throw new ApiError(404, 'NOT_FOUND', '항목을 찾을 수 없습니다.')
        return structuredClone(v) as T
      },
      post: async <T,>(): Promise<T> => ({}) as T,
    }
  }

  it('loads the item and its links alone, from its type\'s list messages for that id, and edits it as a list would', async () => {
    const socket = new FakeSocket()
    const api = routes({
      '/api/items/5': item({ id: 5, name: '하나' }), '/api/items/5/links': link(1, 'USES', 5, 300),
      '/api/items/5/comment-counts': { 'fields.content': 2 }, '/api/items/5/attachment-count': { count: 3 }, '/api/items/5/impact-count': { count: 2 },
      '/api/items/5/analysis': { unreviewed: true, proposals: { name: '둘' } },
    })
    const store = new ListStore({ project: P, type: 'SCREEN', itemId: 5, socket, api })
    await store.load()
    expect(socket.sent[0]).toEqual({ t: 'sub', project: P, type: 'SCREEN', parent: null })
    expect(api.calls.sort()).toEqual(['/api/items/5', '/api/items/5/analysis', '/api/items/5/attachment-count', '/api/items/5/comment-counts',
      '/api/items/5/impact-count', '/api/items/5/links'])
    expect([...store.getSnapshot().analysis]).toEqual([[5, { unreviewed: true, proposals: { name: '둘' } }]])
    expect([...store.getSnapshot().commentCounts]).toEqual([[5, { 'fields.content': 2 }]])
    expect([...store.getSnapshot().attachmentCounts]).toEqual([[5, 3]])
    expect([...store.getSnapshot().impactCounts]).toEqual([[5, 2]])
    socket.emit({ t: 'comments', project: P, type: 'SCREEN', item: 6, counts: { _row: 1 } })
    socket.emit({ t: 'comments', project: P, type: 'SCREEN', item: 5, counts: { _row: 1 } })
    expect([...store.getSnapshot().commentCounts]).toEqual([[5, { _row: 1 }]])
    socket.emit({ t: 'attachments', project: P, type: 'SCREEN', item: 6, count: 9 })
    socket.emit({ t: 'attachments', project: P, type: 'SCREEN', item: 5, count: 4 })
    expect([...store.getSnapshot().attachmentCounts]).toEqual([[5, 4]])
    socket.emit({ t: 'impact', project: P, type: 'SCREEN', counts: { 5: 1, 6: 3 } })
    expect([...store.getSnapshot().impactCounts]).toEqual([[5, 1]])
    let s = store.getSnapshot()
    expect(s.loaded).toBe(true)
    expect(s.items.map((i) => [i.id, i.name])).toEqual([[5, '하나']])
    expect(s.links.map((l) => l.id)).toEqual([1])

    socket.emit(itemsMsg([item({ id: 5, name: '바뀜', version: 2 }), item({ id: 6 })]))
    socket.emit(linksMsg([link(2, 'USES', 5, 301), link(3, 'USES', 6, 302)], [1]))
    s = store.getSnapshot()
    expect(s.items.map((i) => [i.id, i.name])).toEqual([[5, '바뀜']])
    expect(s.links.map((l) => l.id)).toEqual([2])

    const op = store.applyBatch({ edits: [{ itemId: 5, field: 'name', value: '내가' }] })!
    expect(socket.batches().map((b) => b.op)).toEqual([op])
    expect(store.getSnapshot().items[0].name).toBe('내가')

    socket.emit(itemsMsg([], [6]))
    expect(store.getSnapshot().items.map((i) => i.id)).toEqual([5])
    socket.emit(itemsMsg([], [5]))
    expect(store.getSnapshot().items).toEqual([])
  })

  it('a deleted item loads as none, saying so', async () => {
    const socket = new FakeSocket()
    const api = routes({ '/api/items/5': item({ id: 5 }) }) // the links of a deleted item: 404
    const store = new ListStore({ project: P, type: 'SCREEN', itemId: 5, socket, api })
    await store.load()
    const s = store.getSnapshot()
    expect(s.items).toEqual([])
    expect(s.error).toBe('삭제되었거나 없는 항목입니다.')
  })

  it('of the list\'s batches still in the outbox, shows only the edits of its item, never their new rows', async () => {
    const socket = new FakeSocket()
    socket.adopted.push({
      op: 'o1', project: P, list: LIST, sent: true, tempIds: [-900],
      batch: { creates: [{ type: 'SCREEN', parentId: null, afterId: 5, values: {} }], edits: [{ itemId: 5, field: 'name', value: '밖' }, { itemId: 6, field: 'name', value: '딴' }] },
    })
    const api = routes({ '/api/items/5': item({ id: 5 }), '/api/items/5/links': linkSet() })
    const store = new ListStore({ project: P, type: 'SCREEN', itemId: 5, socket, api })
    await store.load()
    const s = store.getSnapshot()
    expect(s.items.map((i) => [i.id, i.name])).toEqual([[5, '밖']])
    expect([...s.pending.keys()]).toEqual(['5|name'])
  })
})

/** One link as the server sends it, with the labels of its ends. */
function link(id: number, type: string, from: number, to: number, fromType = 'BA_REQ', toType = 'SCREEN'): LinkSet {
  const [f, t] = type === 'USES' && fromType === 'BA_REQ' ? ['SCREEN', 'PROGRAM'] : [fromType, toType]
  const label = (rid: number, rt: string) => ({ id: rid, type: rt, code: `C${rid}`, name: null })
  return { links: [{ id, type, fromId: from, toId: to, attrs: {} }], ends: [label(from, f), label(to, t)] }
}

/** Links sent together: each end once. */
function linkSet(...sets: LinkSet[]): LinkSet {
  const ends = new Map(sets.flatMap((s) => s.ends).map((e) => [e.id, e]))
  return { links: sets.flatMap((s) => s.links), ends: [...ends.values()] }
}

function linksMsg(added: LinkSet[], removed: number[] = []): ServerMsg {
  const s = linkSet(...added)
  return { t: 'links', added: s.links, removed, ends: s.ends }
}

describe('ListStore: link cells (F22)', () => {
  afterEach(() => vi.useRealTimers())

  it('sends every cell in one POST, shows the typed text as pending, then applies the links and marks a refused cell', async () => {
    const { api, store } = await setup([item({ id: 1 }), item({ id: 2 })], { links: link(10, 'REQ_ITEM', 7, 1) })
    let answer!: () => void
    const answered = new Promise<void>((r) => (answer = r))
    api.postAnswer = () => answered.then(() => ({
      cells: [
        { itemId: 1, column: 'link:REQ_ITEM:in', codes: [{ id: 8, type: 'BA_REQ', code: 'C8', name: null }],
          added: [{ id: 8, type: 'BA_REQ', code: 'C8', name: null }], removed: [{ id: 7, type: 'BA_REQ', code: 'C7', name: null }], error: null },
        { itemId: 2, column: 'link:REQ_ITEM:in', codes: [], added: [], removed: [],
          error: { code: 'UNKNOWN_CODE', message: 'X는 이 프로젝트에 없습니다.' } },
      ],
      links: { added: [{ id: 11, type: 'REQ_ITEM', fromId: 8, toId: 1, attrs: {} }], removed: [10],
        ends: [{ id: 8, type: 'BA_REQ', code: 'C8', name: null }, { id: 1, type: 'SCREEN', code: 'C1', name: null }] },
    }))
    const cells = [{ itemId: 1, column: 'link:REQ_ITEM:in', text: 'C8' }, { itemId: 2, column: 'link:REQ_ITEM:in', text: 'X' }]
    const done = store.applyLinkCells(cells)
    expect(api.posts).toEqual([{ path: `/api/projects/${P}/link-cells`, body: { cells } }])
    expect(store.getSnapshot().pending.get('1|link:REQ_ITEM:in')).toBe('C8')
    answer()
    const a = await done
    expect(a?.cells).toHaveLength(2)
    const s = store.getSnapshot()
    expect(s.pending.size).toBe(0)
    expect(s.links.map((l) => [l.id, l.from.id, l.to.id])).toEqual([[11, 8, 1]])
    expect(s.rejected.get('2|link:REQ_ITEM:in')?.message).toBe('X는 이 프로젝트에 없습니다.')
    expect(s.rejected.has('1|link:REQ_ITEM:in')).toBe(false)
  })

  it('a request that fails whole marks every cell and says why; nothing was linked', async () => {
    const { api, store } = await setup([item({ id: 1 })])
    api.postAnswer = () => Promise.reject(new ApiError(400, 'INVALID_COLUMN', '연결 열이 아닙니다.'))
    expect(await store.applyLinkCells([{ itemId: 1, column: 'link:REQ_ITEM:in', text: 'C8' }])).toBeNull()
    const s = store.getSnapshot()
    expect(s.rejected.get('1|link:REQ_ITEM:in')?.message).toBe('연결 열이 아닙니다.')
    expect(s.notice?.message).toBe('연결 열이 아닙니다.')
    expect(s.pending.size).toBe(0)
  })

  it('되돌리기 posts the removed ends by id to restore, showing nothing as pending', async () => {
    const { api, store } = await setup([item({ id: 1 })])
    api.postAnswer = () => ({ cells: [], links: { added: [], removed: [], ends: [] } })
    const done = store.restoreLinks([{ itemId: 1, column: 'link:REQ_ITEM:in', ids: [7] }])
    expect(store.getSnapshot().pending.size).toBe(0)
    await done
    expect(api.posts).toEqual([{ path: `/api/projects/${P}/link-cells/restore`, body: { cells: [{ itemId: 1, column: 'link:REQ_ITEM:in', ids: [7] }] } }])
  })
})

describe('ListStore: BUSY', () => {
  afterEach(() => vi.useRealTimers())
  const BUSY_MSG = '다른 작업이 끝나기를 기다리는 중입니다. 잠시 후 다시 시도하세요.'

  it('a BUSY answer keeps the batch: still shown and pending, and sent again with the same op after a pause', async () => {
    vi.useFakeTimers()
    const { socket, store } = await setup([item({ id: 1, name: 'a' })])
    const op = store.applyBatch({ edits: [{ itemId: 1, field: 'name', value: 'x' }], creates: [{ values: { name: '새' } }] })!
    const [temp] = store.tempIdsOf(op)
    socket.emit({ t: 'error', op, code: 'BUSY', message: BUSY_MSG })
    const s = store.getSnapshot()
    expect(s.items.map((i) => [i.id, i.name])).toEqual([[1, 'x'], [temp, '새']])
    expect([...s.pending.keys()]).toContain('1|name')
    expect(s.rejected.size).toBe(0)
    expect(s.notice).toMatchObject({ code: 'BUSY', message: BUSY_MSG })
    expect(socket.tracked.has(op)).toBe(true)
    expect(socket.batches()).toHaveLength(1)

    await vi.advanceTimersByTimeAsync(5_000)
    expect(socket.batches().map((b) => b.op)).toEqual([op, op])
    expect(socket.batches()[1].batch).toEqual(socket.batches()[0].batch)
    socket.emit(itemsMsg([item({ id: 1, name: 'x', version: 2 }), item({ id: 50, name: '새', sortKey: 'a2' })]))
    socket.emit(ack(op, { createdIds: [50] }))
    expect(store.getSnapshot().pending.size).toBe(0)
    expect(socket.tracked.has(op)).toBe(false)
    store.dispose()
  })

  it('sent again after a later batch, a BUSY batch leaves out the cells, moves and rows the later one changes', async () => {
    vi.useFakeTimers()
    const { socket, store } = await setup([item({ id: 1, name: 'a' }), item({ id: 2 }), item({ id: 3 })])
    const first = store.applyBatch({
      edits: [{ itemId: 1, field: 'name', value: 'old' }, { itemId: 1, field: 'status', value: '검토중' }, { itemId: 3, field: 'name', value: '곧 삭제' }],
      moves: [{ itemId: 2, afterId: null }],
    })!
    const later = store.applyBatch({ edits: [{ itemId: 1, field: 'name', value: 'new' }], moves: [{ itemId: 2, afterId: 1 }], deletes: [3] })!
    socket.emit({ t: 'error', op: first, code: 'BUSY', message: BUSY_MSG })
    socket.emit(itemsMsg([item({ id: 1, name: 'new', version: 2 }), item({ id: 2, sortKey: 'a1x', version: 2 })], [3]))
    socket.emit(ack(later))
    expect(store.getSnapshot().byId.get(1)?.name).toBe('new')
    await vi.advanceTimersByTimeAsync(5_000)
    const resent = socket.batches().slice(2)
    expect(resent.map((b) => [b.op, b.batch])).toEqual([[first, { edits: [{ itemId: 1, field: 'status', value: '검토중' }] }]])
    store.dispose()
  })

  it('a BUSY answer to a batch the store no longer has, or to none, changes nothing but the notice', async () => {
    vi.useFakeTimers()
    const { socket, store } = await setup([item({ id: 1, name: 'a' })])
    const op = store.applyBatch({ edits: [{ itemId: 1, field: 'name', value: 'x' }] })!
    socket.emit(ack(op))
    socket.emit({ t: 'error', op, code: 'BUSY', message: BUSY_MSG })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(socket.batches()).toHaveLength(1)
    store.dispose()
  })
})
