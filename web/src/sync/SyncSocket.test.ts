import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../api/http'
import { SyncSocket } from './SyncSocket'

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
