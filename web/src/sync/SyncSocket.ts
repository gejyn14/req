import { api, ApiError, redirectToLogin } from '../api/http'
import type { Batch, ItemDto, LinkView, Rejection } from '../api/types'
import { buildId } from '../buildId'

/** A list on the wire: (project, type, parent); `parent` is set only for a child type scoped to one parent. */
export interface ListKeyMsg {
  project: number
  type: string
  parent: number | null
}

export interface PresenceUser {
  id: number
  name: string
  color: string
  item: number | null
  field: string | null
}

/** What the client sends (req.sync.SyncMessages.ClientMessage). */
export type ClientMsg =
  | { t: 'hello'; build: string }
  | ({ t: 'sub' | 'unsub' } & ListKeyMsg)
  | ({ t: 'focus'; item: number | null; field: string | null } & ListKeyMsg)
  | { t: 'batch'; op: string; project: number; batch: Batch }
  | { t: 'ping' }

/** What the server sends (req.sync.SyncMessages). The sender gets its own `items` echo before its `ack`. */
export type ServerMsg =
  | { t: 'hello'; build: string; reload: boolean; user: { id: number; name: string; color: string } }
  | { t: 'ack'; op: string; batchId: string; rejected: Rejection[]; createdIds: (number | null)[] }
  | { t: 'error'; op?: string; code: string; message: string }
  | ({ t: 'items'; by: number; batchId: string; items: ItemDto[]; deleted: number[] } & ListKeyMsg)
  | ({ t: 'reload' } & ListKeyMsg)
  | { t: 'links'; added: LinkView[]; removed: number[] }
  | ({ t: 'presence'; users: PresenceUser[] } & ListKeyMsg)
  | { t: 'template'; project: number; type: string; version: number }
  | { t: 'pong' }

export type MsgOf<T extends ServerMsg['t']> = Extract<ServerMsg, { t: T }>

export type SocketState = 'connecting' | 'open' | 'closed'

/** What a ListStore needs from the socket; SyncSocket implements it and tests fake it. */
export interface SocketLike {
  readonly state: SocketState
  /** False (and dropped) while the socket is not open. */
  send(msg: ClientMsg): boolean
  on<T extends ServerMsg['t']>(t: T, h: (m: MsgOf<T>) => void): () => void
  onState(h: (s: SocketState) => void): () => void
  /** Resolves once the server has handled everything sent before it (ping → pong; one socket handles messages in order). */
  barrier(): Promise<void>
}

export interface SocketStatus {
  state: SocketState
  /** The server runs another build: show "새 버전이 있습니다 · 새로고침"; never reload by ourselves. */
  reloadAvailable: boolean
}

export interface SyncSocketOptions {
  url?: string
  build?: string
  createSocket?: (url: string) => WebSocket
  /** GET /api/auth/me; rejects with ApiError 401 when the session is gone. */
  checkSession?: () => Promise<void>
  onSessionEnd?: () => void
}

/** Close codes that mean the HTTP session ended: ours (4401) and Tomcat's own for a closed session (1008). */
const SESSION_ENDED = new Set([4401, 1008])
const BACKOFF_MS = [500, 1000, 2000, 4000]
const BACKOFF_MAX_MS = 10_000
const KEEPALIVE_MS = 5 * 60_000
const ACTIVITY_EVENTS = ['keydown', 'pointerdown', 'wheel'] as const

function defaultUrl(): string {
  return `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`
}

/**
 * The app's one WebSocket (/ws). Says hello with the build id, dispatches server messages by type, and reconnects
 * with backoff 0.5s, 1s, 2s, 4s, then 10s. A close with 4401 or 1008 means the session ended: go to /login, no
 * reconnect. A connection that closes before opening may be a refused handshake (whose HTTP status a browser cannot
 * read), so the session is checked over REST first. While the user is active the HTTP session is kept alive with
 * GET /api/auth/me every 5 minutes: socket traffic does not refresh it.
 */
export class SyncSocket implements SocketLike {
  state: SocketState = 'closed'
  private status: SocketStatus = { state: 'closed', reloadAvailable: false }
  private ws: WebSocket | null = null
  private readonly handlers = new Map<string, Set<(m: ServerMsg) => void>>()
  private readonly stateHandlers = new Set<(s: SocketState) => void>()
  private readonly statusHandlers = new Set<() => void>()
  private barriers: { resolve: () => void; reject: (e: Error) => void }[] = []
  private attempt = 0
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private keepAliveTimer: ReturnType<typeof setInterval> | null = null
  private lastActivity = Date.now()
  private stopped = true
  private readonly url: string
  private readonly build: string
  private readonly createSocket: (url: string) => WebSocket
  private readonly checkSession: () => Promise<void>
  private readonly onSessionEnd: () => void

  constructor(opts: SyncSocketOptions = {}) {
    this.url = opts.url ?? defaultUrl()
    this.build = opts.build ?? buildId
    this.createSocket = opts.createSocket ?? ((url) => new WebSocket(url))
    this.checkSession = opts.checkSession ?? (async () => void (await api.get('/api/auth/me')))
    this.onSessionEnd = opts.onSessionEnd ?? redirectToLogin
  }

  connect(): void {
    if (!this.stopped) return
    this.stopped = false
    this.lastActivity = Date.now()
    for (const t of ACTIVITY_EVENTS) window.addEventListener(t, this.markActive, { capture: true, passive: true })
    this.keepAliveTimer = setInterval(this.keepAlive, KEEPALIVE_MS)
    this.open()
  }

  /** Stops for good: no reconnect, no keep-alive. */
  close(): void {
    this.stopped = true
    if (this.retryTimer) clearTimeout(this.retryTimer)
    if (this.keepAliveTimer) clearInterval(this.keepAliveTimer)
    this.retryTimer = this.keepAliveTimer = null
    for (const t of ACTIVITY_EVENTS) window.removeEventListener(t, this.markActive, { capture: true })
    const ws = this.ws
    this.ws = null
    if (ws) {
      ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null
      ws.close(1000)
    }
    this.failBarriers()
    this.setState('closed')
  }

  send(msg: ClientMsg): boolean {
    if (this.state !== 'open' || !this.ws) return false
    this.ws.send(JSON.stringify(msg))
    return true
  }

  on<T extends ServerMsg['t']>(t: T, h: (m: MsgOf<T>) => void): () => void {
    let set = this.handlers.get(t)
    if (!set) this.handlers.set(t, (set = new Set()))
    const fn = h as (m: ServerMsg) => void
    set.add(fn)
    return () => void set.delete(fn)
  }

  onState(h: (s: SocketState) => void): () => void {
    this.stateHandlers.add(h)
    return () => void this.stateHandlers.delete(h)
  }

  barrier(): Promise<void> {
    if (this.state !== 'open') return Promise.reject(new Error('socket closed'))
    return new Promise((resolve, reject) => {
      this.barriers.push({ resolve, reject })
      this.send({ t: 'ping' })
    })
  }

  /** For useSyncExternalStore: the same object until the state or the reload flag changes. */
  getStatus = (): SocketStatus => this.status

  subscribeStatus = (cb: () => void): (() => void) => {
    this.statusHandlers.add(cb)
    return () => void this.statusHandlers.delete(cb)
  }

  private open(): void {
    this.retryTimer = null
    if (this.stopped) return
    let opened = false
    const ws = this.createSocket(this.url)
    this.ws = ws
    this.setState('connecting')
    ws.onopen = () => {
      opened = true
      ws.send(JSON.stringify({ t: 'hello', build: this.build } satisfies ClientMsg))
      this.setState('open')
    }
    ws.onmessage = (e: MessageEvent) => this.receive(e.data)
    ws.onerror = () => {} // a close event follows
    ws.onclose = (e: CloseEvent) => {
      if (this.ws !== ws) return
      this.ws = null
      this.failBarriers()
      this.setState('closed')
      this.closed(e.code, opened)
    }
  }

  private closed(code: number, wasOpen: boolean): void {
    if (this.stopped) return
    if (SESSION_ENDED.has(code)) return this.endSession()
    if (wasOpen) return this.scheduleRetry()
    this.checkSession().then(
      () => this.scheduleRetry(),
      (e: unknown) => (e instanceof ApiError && e.status === 401 ? this.endSession() : this.scheduleRetry()),
    )
  }

  private endSession(): void {
    this.close()
    this.onSessionEnd()
  }

  private scheduleRetry(): void {
    if (this.stopped || this.retryTimer) return
    const delay = this.attempt < BACKOFF_MS.length ? BACKOFF_MS[this.attempt] : BACKOFF_MAX_MS
    this.attempt++
    this.retryTimer = setTimeout(() => this.open(), delay)
  }

  private receive(data: unknown): void {
    let m: ServerMsg
    try {
      m = JSON.parse(String(data)) as ServerMsg
    } catch {
      return
    }
    if (m.t === 'hello') {
      this.attempt = 0
      if (m.reload && !this.status.reloadAvailable) this.setStatus({ ...this.status, reloadAvailable: true })
    } else if (m.t === 'pong') {
      this.barriers.shift()?.resolve()
    }
    this.handlers.get(m.t)?.forEach((h) => {
      try {
        h(m)
      } catch (e) {
        console.error('sync handler failed', e)
      }
    })
  }

  private failBarriers(): void {
    const pending = this.barriers
    this.barriers = []
    pending.forEach((b) => b.reject(new Error('socket closed')))
  }

  private setState(s: SocketState): void {
    if (this.state === s) return
    this.state = s
    this.setStatus({ ...this.status, state: s })
    this.stateHandlers.forEach((h) => h(s))
  }

  private setStatus(s: SocketStatus): void {
    this.status = s
    this.statusHandlers.forEach((h) => h())
  }

  private readonly markActive = (): void => {
    this.lastActivity = Date.now()
  }

  /** An idle tab does not ping, so a user who is really away still times out. */
  private readonly keepAlive = (): void => {
    if (Date.now() - this.lastActivity <= KEEPALIVE_MS) this.checkSession().catch(() => {})
  }
}
