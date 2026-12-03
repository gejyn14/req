import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../api/http'
import type { ItemDto, ListPayload } from '../api/types'
import { ListStore } from './ListStore'
import { MAX_BATCH_BYTES, SyncSocket } from './SyncSocket'

/** Just enough of a browser WebSocket for SyncSocket. */
class FakeWs {
  static all: FakeWs[] = []
  readyState = 0
  sent: unknown[] = []
  onopen: (() => void) | null = null
  onmessage: ((e: { data: string }) => void) | null = null
  onclose: ((e: { code: number }) => void) | null = null
  onerror: (() => void) | null = null
  closedWith: number | null = null

  constructor(public url: string) {
    FakeWs.all.push(this)
  }

  send(text: string): void {
    this.sent.push(JSON.parse(text))
  }

  close(code = 1000): void {
    this.closedWith = code
    this.readyState = 3
  }

  open(): void {
    this.readyState = 1
    this.onopen?.()
  }

  receive(m: unknown): void {
    this.onmessage?.({ data: JSON.stringify(m) })
  }

  serverClose(code: number): void {
    this.readyState = 3
    this.onclose?.({ code })
  }
}

const last = () => FakeWs.all[FakeWs.all.length - 1]
const HELLO = { t: 'hello', build: '0.1.0-7', reload: false, user: { id: 1, name: '김', color: '#000' } }
const batchesOf = (ws: FakeWs) => ws.sent.filter((m) => (m as { t: string }).t === 'batch')

const ITEM: ItemDto = {
  id: 1, type: 'SCREEN', code: 'SCR-1', name: 'a', bizId: null, systemId: null, origin: 'CURRENT', ownerId: null, ownerIds: [], status: null,
  parentId: null, sortKey: 'a1', fields: {}, version: 1, createdBy: 1, updatedBy: 1, updatedAt: '2026-11-24T00:00:00Z',
}
const listApi = {
  get: async <T,>(): Promise<T> => ({ templateVersion: 1, items: [ITEM], links: [], ends: [], commentCounts: {}, attachmentCounts: {}, impactCounts: {} }) satisfies ListPayload as T,
  post: async <T,>(): Promise<T> => ({}) as T,
}

/** An open, greeted socket and a loaded store on it. */
async function liveStore() {
  const made = make()
  made.socket.connect()
  last().open()
  last().receive(HELLO)
  const store = new ListStore({ project: 1, type: 'SCREEN', socket: made.socket, api: listApi })
  const loading = store.load()
  last().receive({ t: 'pong' })
  await vi.advanceTimersByTimeAsync(0)
  await loading
  return { ...made, store }
}

function make(over: { checkSession?: () => Promise<void> } = {}) {
  const onSessionEnd = vi.fn()
  const checkSession = vi.fn(over.checkSession ?? (async () => {}))
  const socket = new SyncSocket({
    url: 'ws://test/ws',
    build: '0.1.0-7',
    createSocket: (url) => new FakeWs(url) as unknown as WebSocket,
    checkSession,
    onSessionEnd,
  })
  return { socket, onSessionEnd, checkSession }
}

describe('SyncSocket', () => {
  beforeEach(() => {
    FakeWs.all = []
    vi.useFakeTimers()
  })
  afterEach(() => vi.useRealTimers())

  it('says hello with the build id on open, then reports open', () => {
    const { socket } = make()
    const states: string[] = []
    socket.onState((s) => states.push(s))
    socket.connect()
    expect(socket.state).toBe('connecting')
    last().open()
    expect(last().sent).toEqual([{ t: 'hello', build: '0.1.0-7' }])
    expect(socket.state).toBe('open')
    expect(states).toEqual(['connecting', 'open'])
    socket.close()
  })

  it('dispatches server messages by type', () => {
    const { socket } = make()
    socket.connect()
    last().open()
    const seen: unknown[] = []
    const off = socket.on('presence', (m) => seen.push(m.users))
    last().receive({ t: 'presence', project: 1, type: 'SCREEN', parent: null, users: [{ id: 1 }] })
    off()
    last().receive({ t: 'presence', project: 1, type: 'SCREEN', parent: null, users: [] })
    expect(seen).toEqual([[{ id: 1 }]])
    socket.close()
  })

  it('reconnects with backoff 0.5s, 1s, 2s, 4s, then 10s', async () => {
    const { socket } = make()
    socket.connect()
    last().open()
    const delays: number[] = []
    for (let i = 0; i < 6; i++) {
      const before = FakeWs.all.length
      last().serverClose(1006) // closed after open: no handshake failure, no hello in between
      let waited = 0
      while (FakeWs.all.length === before) {
        await vi.advanceTimersByTimeAsync(100)
        waited += 100
      }
      delays.push(waited)
      last().open()
    }
    expect(delays).toEqual([500, 1000, 2000, 4000, 10000, 10000])
    socket.close()
  })

  it('a hello resets the backoff', async () => {
    const { socket } = make()
    socket.connect()
    last().open()
    last().serverClose(1006)
    await vi.advanceTimersByTimeAsync(500)
    last().open()
    last().serverClose(1006)
    await vi.advanceTimersByTimeAsync(1000)
    last().open()
    last().receive({ t: 'hello', build: '0.1.0-7', reload: false, user: { id: 1, name: 'a', color: '#000' } })
    const before = FakeWs.all.length
    last().serverClose(1011)
    await vi.advanceTimersByTimeAsync(500)
    expect(FakeWs.all.length).toBe(before + 1)
    socket.close()
  })

  it('4401 ends the session: no reconnect', async () => {
    const { socket, onSessionEnd } = make()
    socket.connect()
    last().open()
    last().serverClose(4401)
    await vi.advanceTimersByTimeAsync(30000)
    expect(FakeWs.all).toHaveLength(1)
    expect(onSessionEnd).toHaveBeenCalledTimes(1)
    expect(socket.state).toBe('closed')
  })

  it('1008 is treated as session end too', async () => {
    const { socket, onSessionEnd } = make()
    socket.connect()
    last().open()
    last().serverClose(1008)
    await vi.advanceTimersByTimeAsync(30000)
    expect(FakeWs.all).toHaveLength(1)
    expect(onSessionEnd).toHaveBeenCalledTimes(1)
  })

  it('a close before open checks the session, and a 401 stops reconnecting', async () => {
    const { socket, onSessionEnd, checkSession } = make({
      checkSession: async () => {
        throw new ApiError(401, 'UNAUTHENTICATED', '로그인이 필요합니다.')
      },
    })
    socket.connect()
    last().serverClose(1006) // the handshake failed
    await vi.advanceTimersByTimeAsync(30000)
    expect(checkSession).toHaveBeenCalledTimes(1)
    expect(onSessionEnd).toHaveBeenCalledTimes(1)
    expect(FakeWs.all).toHaveLength(1)
  })

  it('a close before open with a live session keeps reconnecting', async () => {
    const { socket, onSessionEnd, checkSession } = make()
    socket.connect()
    last().serverClose(1006)
    await vi.advanceTimersByTimeAsync(500)
    expect(checkSession).toHaveBeenCalledTimes(1)
    expect(onSessionEnd).not.toHaveBeenCalled()
    expect(FakeWs.all).toHaveLength(2)
    socket.close()
  })

  it('hello.reload shows the reload bar flag and does not reload', () => {
    const { socket } = make()
    socket.connect()
    last().open()
    expect(socket.getStatus().reloadAvailable).toBe(false)
    last().receive({ t: 'hello', build: '0.1.0-8', reload: true, user: { id: 1, name: 'a', color: '#000' } })
    expect(socket.getStatus().reloadAvailable).toBe(true)
    socket.close()
  })

  it('barrier resolves on the matching pong, in order, and rejects on close', async () => {
    const { socket } = make()
    socket.connect()
    last().open()
    const order: string[] = []
    const a = socket.barrier().then(() => order.push('a'))
    const b = socket.barrier().then(() => order.push('b'))
    expect(last().sent.filter((m) => (m as { t: string }).t === 'ping')).toHaveLength(2)
    last().receive({ t: 'pong' })
    await a
    expect(order).toEqual(['a'])
    const c = socket.barrier()
    last().serverClose(1006)
    await expect(c).rejects.toThrow()
    last().receive({ t: 'pong' })
    await b.catch(() => {})
    socket.close()
  })

  it('send returns false and drops the message while not open', () => {
    const { socket } = make()
    socket.connect()
    expect(socket.send({ t: 'ping' })).toBe(false)
    last().open()
    expect(socket.send({ t: 'ping' })).toBe(true)
    socket.close()
  })

  it('an edit made while closed outlives its store: sent after the next hello with the same op id', async () => {
    const { socket, store } = await liveStore()
    last().serverClose(1006)
    const op = store.applyBatch({ edits: [{ itemId: 1, field: 'name', value: 'x' }] })
    expect(socket.getStatus().unsaved).toBe(1)
    store.dispose()
    expect(socket.getStatus().unsaved).toBe(1)
    let saved = false
    void socket.whenSaved().then(() => (saved = true))

    await vi.advanceTimersByTimeAsync(500)
    last().open()
    expect(batchesOf(last())).toEqual([]) // not before the server's hello
    last().receive(HELLO)
    expect(batchesOf(last())).toEqual([{ t: 'batch', op, project: 1, batch: { edits: [{ itemId: 1, field: 'name', value: 'x' }] } }])

    last().receive({ t: 'ack', op, batchId: 'b', rejected: [], createdIds: [] }) // no store left: dropped quietly
    await vi.advanceTimersByTimeAsync(0)
    expect(socket.getStatus().unsaved).toBe(0)
    expect(saved).toBe(true)
    socket.close()
  })

  it('a handed-over batch waiting for a created row goes out with the real id once the create is acked', async () => {
    const { socket, store } = await liveStore()
    last().serverClose(1006)
    const create = store.applyBatch({ creates: [{ values: { name: '새' } }] })!
    const [temp] = store.tempIdsOf(create)
    const edit = store.applyBatch({ edits: [{ itemId: temp, field: 'code', value: 'S-9' }] })
    store.dispose()
    await vi.advanceTimersByTimeAsync(500)
    last().open()
    last().receive(HELLO)
    expect(batchesOf(last()).map((m) => (m as { op: string }).op)).toEqual([create])
    last().receive({ t: 'ack', op: create, batchId: 'b', rejected: [], createdIds: [77] })
    expect(batchesOf(last())[1]).toEqual({ t: 'batch', op: edit, project: 1, batch: { edits: [{ itemId: 77, field: 'code', value: 'S-9' }] } })
    expect(socket.getStatus().unsaved).toBe(1)
    socket.close()
  })

  it('a handed-over batch already sent on this connection is not sent twice, but is resent after a reconnect', async () => {
    const { socket, store } = await liveStore()
    const op = store.applyBatch({ edits: [{ itemId: 1, field: 'name', value: 'x' }] })
    expect(batchesOf(last())).toHaveLength(1)
    store.dispose()
    expect(batchesOf(last())).toHaveLength(1)
    last().serverClose(1006)
    await vi.advanceTimersByTimeAsync(500)
    last().open()
    last().receive(HELLO)
    expect(batchesOf(last())).toEqual([{ t: 'batch', op, project: 1, batch: { edits: [{ itemId: 1, field: 'name', value: 'x' }] } }])
    last().receive({ t: 'error', op, code: 'FORBIDDEN', message: '권한이 없습니다.' }) // final, dropped quietly
    expect(socket.getStatus().unsaved).toBe(0)
    socket.close()
  })

  it('a handed-over batch waiting for a created row holds back the ones after it', async () => {
    const { socket, store } = await liveStore()
    last().serverClose(1006)
    const create = store.applyBatch({ creates: [{ values: { name: '새' } }] })!
    const [temp] = store.tempIdsOf(create)
    const held = store.applyBatch({ edits: [{ itemId: temp, field: 'name', value: 'x' }, { itemId: 1, field: 'name', value: 'old' }] })
    const later = store.applyBatch({ edits: [{ itemId: 1, field: 'name', value: 'new' }] })
    store.dispose()
    await vi.advanceTimersByTimeAsync(500)
    last().open()
    last().receive(HELLO)
    expect(batchesOf(last()).map((m) => (m as { op: string }).op)).toEqual([create])
    last().receive({ t: 'ack', op: create, batchId: 'b', rejected: [], createdIds: [77] })
    expect(batchesOf(last()).map((m) => (m as { op: string }).op)).toEqual([create, held, later])
    socket.close()
  })

  it('pendingFor lists the outbox entries of one list, as copies', async () => {
    const { socket, store } = await liveStore()
    const op = store.applyBatch({ edits: [{ itemId: 1, field: 'name', value: 'x', local: 'x!' }] })
    store.dispose()
    const key = { project: 1, type: 'SCREEN', parent: null }
    const [e] = socket.pendingFor(key)
    expect(e).toMatchObject({ op, list: key, batch: { edits: [{ itemId: 1, field: 'name', value: 'x' }] }, locals: { '1|name': 'x!' } })
    e.batch.edits![0].value = 'changed'
    expect(socket.pendingFor(key)[0].batch.edits![0].value).toBe('x')
    expect(socket.pendingFor({ ...key, type: 'PROGRAM' })).toEqual([])
    last().receive({ t: 'ack', op, batchId: 'b', rejected: [], createdIds: [] })
    expect(socket.pendingFor(key)).toEqual([])
    socket.close()
  })

  it('keeps the HTTP session alive every 5 minutes while the user is active', async () => {
    const { socket, checkSession } = make()
    socket.connect()
    last().open()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }))
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(checkSession).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(5 * 60_000) // no activity in the last 5 minutes
    expect(checkSession).toHaveBeenCalledTimes(1)
    window.dispatchEvent(new Event('pointerdown'))
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(checkSession).toHaveBeenCalledTimes(2)
    socket.close()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }))
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(checkSession).toHaveBeenCalledTimes(2)
  })
})

describe('SyncSocket: BUSY', () => {
  beforeEach(() => {
    FakeWs.all = []
    vi.useFakeTimers()
  })
  afterEach(() => vi.useRealTimers())

  it('a handed-over batch answered BUSY stays unsaved and is sent again after a pause, leaving out what later ones change', async () => {
    const { socket, store } = await liveStore()
    const first = store.applyBatch({ edits: [{ itemId: 1, field: 'name', value: 'old' }, { itemId: 1, field: 'status', value: '검토중' }] })
    const later = store.applyBatch({ edits: [{ itemId: 1, field: 'name', value: 'new' }] })
    store.dispose()
    expect(batchesOf(last())).toHaveLength(2)
    last().receive({ t: 'error', op: first, code: 'BUSY', message: '다른 작업이 끝나기를 기다리는 중입니다. 잠시 후 다시 시도하세요.' })
    expect(socket.getStatus().unsaved).toBe(2)
    expect(socket.pendingFor({ project: 1, type: 'SCREEN', parent: null }).map((e) => e.op)).toEqual([first, later])
    await vi.advanceTimersByTimeAsync(5_000)
    expect(batchesOf(last()).slice(2)).toEqual([
      { t: 'batch', op: first, project: 1, batch: { edits: [{ itemId: 1, field: 'status', value: '검토중' }] } },
    ])
    last().receive({ t: 'ack', op: later, batchId: 'b', rejected: [], createdIds: [] })
    last().receive({ t: 'ack', op: first, batchId: 'b', rejected: [], createdIds: [] })
    expect(socket.getStatus().unsaved).toBe(0)
    socket.close()
  })
})

describe('SyncSocket: a batch too big to send', () => {
  const TOO_LARGE = { code: 'BATCH_TOO_LARGE', message: '한 번에 보내기에는 내용이 너무 큽니다. 나눠서 붙여 넣으세요.' }
  const opsOf = (ws: FakeWs) => batchesOf(ws).map((m) => (m as { op: string }).op)

  beforeEach(() => {
    FakeWs.all = []
    vi.useFakeTimers()
  })
  afterEach(() => vi.useRealTimers())

  it('a store refuses a batch above the budget before queueing it: nothing sent or pending, the list as it was, the notice said', async () => {
    const { socket, store } = await liveStore()
    expect(store.applyBatch({ edits: [{ itemId: 1, field: 'name', value: 'a'.repeat(MAX_BATCH_BYTES) }] })).toBeNull()
    // Weighed as UTF-8: Hangul is 3 bytes a character, so a third of the budget in characters is over it.
    expect(store.applyBatch({ creates: [{ values: { name: '가'.repeat(Math.ceil(MAX_BATCH_BYTES / 3)) } }] })).toBeNull()
    const snap = store.getSnapshot()
    expect(batchesOf(last())).toEqual([])
    expect(snap.pending.size).toBe(0)
    expect(snap.items.map((i) => i.name)).toEqual(['a'])
    expect(snap.notice).toMatchObject(TOO_LARGE)
    expect(socket.getStatus().unsaved).toBe(0)

    expect(store.applyBatch({ edits: [{ itemId: 1, field: 'name', value: 'a'.repeat(1_000_000) }] })).not.toBeNull()
    expect(batchesOf(last())).toHaveLength(1)
    socket.close()
  })

  it('a 1009 close fails the oldest batch sent on that connection instead of sending it again; the next goes after the reconnect', async () => {
    const { socket, store } = await liveStore()
    store.applyBatch({ edits: [{ itemId: 1, field: 'name', value: 'x' }] })
    const next = store.applyBatch({ edits: [{ itemId: 1, field: 'status', value: '검토중' }] })!
    expect(batchesOf(last())).toHaveLength(2)
    last().serverClose(1009)
    const snap = store.getSnapshot()
    expect(snap.rejected.get('1|name')).toEqual(TOO_LARGE)
    expect(snap.notice).toMatchObject(TOO_LARGE)
    expect(snap.items[0].name).toBe('a')
    expect(socket.getStatus().unsaved).toBe(1)

    await vi.advanceTimersByTimeAsync(500)
    last().open()
    last().receive(HELLO)
    last().receive({ t: 'pong' })
    await vi.advanceTimersByTimeAsync(0)
    expect(opsOf(last())).toEqual([next])
    last().receive({ t: 'ack', op: next, batchId: 'b', rejected: [], createdIds: [] })
    expect(socket.getStatus().unsaved).toBe(0)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(FakeWs.all).toHaveLength(2) // no reconnect loop
    socket.close()
  })

  it('the outbox drops a handed-over batch the socket was closed over, and sends the next after the reconnect', async () => {
    const { socket, store } = await liveStore()
    store.applyBatch({ edits: [{ itemId: 1, field: 'name', value: 'x' }] })
    const next = store.applyBatch({ edits: [{ itemId: 1, field: 'status', value: '검토중' }] })!
    store.dispose()
    expect(socket.getStatus().unsaved).toBe(2)
    last().serverClose(1009)
    expect(socket.getStatus().unsaved).toBe(1)
    expect(socket.pendingFor({ project: 1, type: 'SCREEN', parent: null }).map((e) => e.op)).toEqual([next])
    await vi.advanceTimersByTimeAsync(500)
    last().open()
    last().receive(HELLO)
    expect(opsOf(last())).toEqual([next])
    socket.close()
  })
})
