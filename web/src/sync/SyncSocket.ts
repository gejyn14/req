import { ApiError, checkSession, sessionEnded } from '../api/http'
import type { AnalysisMark, Batch, Diagram, DiagramNode, ItemDto, ItemLabel, LinkView, NotificationView, Rejection } from '../api/types'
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

/** A user already shown who is now on another cell (`item` null: in the list on no cell). */
export interface PresenceMove {
  id: number
  item: number | null
  field: string | null
}

/**
 * A list's presence: all of it (`users`, sent to a socket that has just subscribed), or what changed since the last
 * message (`joined`, `moved`, `left`; empty parts left out).
 */
export interface PresenceChange {
  users?: PresenceUser[]
  joined?: PresenceUser[]
  moved?: PresenceMove[]
  left?: number[]
}

/** What the client sends (req.sync.SyncMessages.ClientMessage). */
export type ClientMsg =
  | { t: 'hello'; build: string }
  | ({ t: 'sub' | 'unsub' } & ListKeyMsg)
  | ({ t: 'focus'; item: number | null; field: string | null } & ListKeyMsg)
  | { t: 'batch'; op: string; project: number; batch: Batch }
  /** Opens or closes a diagram: its stored changes and others' drags arrive while open. */
  | { t: 'dsub' | 'dunsub'; diagram: number }
  /** Boxes this user is dragging, where they are now; `end`: the drag ended there. */
  | { t: 'drag'; diagram: number; nodes: DragNode[]; end: boolean }
  | { t: 'ping' }

/** What the server sends (req.sync.SyncMessages). The sender gets its own `items` echo before its `ack`. */
export type ServerMsg =
  | { t: 'hello'; build: string; reload: boolean; user: { id: number; name: string; color: string } }
  | { t: 'ack'; op: string; batchId: string; rejected: Rejection[]; createdIds: (number | null)[] }
  | { t: 'error'; op?: string; code: string; message: string }
  | ({ t: 'items'; by: number; batchId: string; items: ItemDto[]; deleted: number[] } & ListKeyMsg)
  | ({ t: 'reload' } & ListKeyMsg)
  /** `ends`: the label of every end of the added links. */
  | { t: 'links'; added: LinkView[]; removed: number[]; ends: ItemLabel[] }
  | ({ t: 'presence' } & PresenceChange & ListKeyMsg)
  | { t: 'template'; project: number; type: string; version: number }
  /** One item's open comment threads by field address (`_row`: the row's), replacing what the client had. */
  | { t: 'comments'; project: number; type: string; item: number; counts: Record<string, number> }
  /** One item's confirmation round or answers changed (its status comes as an `items` message): its FlowView is stale. */
  | { t: 'flow'; project: number; type: string; item: number }
  /** One item's attachments not removed, replacing what the client had. */
  | { t: 'attachments'; project: number; type: string; item: number; count: number }
  /** Open 영향확인 flags of items of one list by item id (0: none), replacing what the client had for those ids. */
  | { t: 'impact'; project: number; type: string; counts: Record<string, number> }
  | { t: 'analysis'; project: number; type: string; marks: Record<string, AnalysisMark> }
  /** The user's unread notifications in the project now, after any of them changed; `note` their newest, after one was written. */
  | { t: 'inbox'; project: number; unread: number; note?: NotificationView }
  /** Someone else is dragging boxes of an open diagram; `end`: the drag ended there (the stored place follows as `diagram`). */
  | { t: 'drag'; diagram: number; by: number; name: string; color: string; nodes: DragNode[]; end: boolean }
  /** An open diagram's nodes as stored now, its new name, or that it was deleted. */
  | { t: 'diagram'; diagram: number; by: number; nodes: DiagramNode[]; name?: string; deleted?: boolean }
  /** To the type's list: a diagram of the type made (a 업무 view's first row too), renamed or deleted. */
  | ({ t: 'diagrams'; diagram: Diagram; deleted?: boolean } & ListKeyMsg)
  | { t: 'pong' }

export type MsgOf<T extends ServerMsg['t']> = Extract<ServerMsg, { t: T }>

/** One box of a drag: the item it shows and where it is. */
export interface DragNode {
  item: number
  x: number
  y: number
}

export type SocketState = 'connecting' | 'open' | 'closed'

/** An unanswered batch whose store went away; the socket keeps sending it until the server answers. */
export interface OutboxEntry {
  op: string
  project: number
  /** The list whose store made it: a new store of that list shows it as pending until it is answered. */
  list: ListKeyMsg
  /** May name temp ids (negative) of creates in other entries: it waits until their acks give the real ids. */
  batch: Batch
  /** The temp id of each create in `batch`, in order. */
  tempIds: number[]
  /** Already sent on the current connection. */
  sent: boolean
  /** What edits showed where that differs from what they send, by `${itemId}|${field}` (a 업무 sent by code shows its id). */
  locals?: Record<string, unknown>
}

/** What a ListStore needs from the socket; SyncSocket implements it and tests fake it. */
export interface SocketLike {
  readonly state: SocketState
  /** False (and dropped) while the socket is not open. */
  send(msg: ClientMsg): boolean
  on<T extends ServerMsg['t']>(t: T, h: (m: MsgOf<T>) => void): () => void
  onState(h: (s: SocketState) => void): () => void
  /** Resolves once the server has handled everything sent before it (ping → pong; one socket handles messages in order). */
  barrier(): Promise<void>
  /** The store owes the server this op (sent or not) until it is answered; counts toward `unsaved`. */
  track(op: string): void
  untrack(op: string): void
  /** Takes over a going store's unanswered batches: sent after every hello, with the same op ids, until answered. */
  adopt(entries: OutboxEntry[]): void
  /** Copies of the outbox entries a store of this list handed over and the server has not answered yet. */
  pendingFor(list: ListKeyMsg): OutboxEntry[]
}

export interface SocketStatus {
  state: SocketState
  /** The server runs another build: show "새 버전이 있습니다. 새로고침"; never reload by ourselves. */
  reloadAvailable: boolean
  /** Batches not answered yet, whether a store or the outbox holds them: reloading now would lose them. */
  unsaved: number
}

export interface SyncSocketOptions {
  url?: string
  build?: string
  createSocket?: (url: string) => WebSocket
  /** GET /api/auth/me; rejects with ApiError 401 when the session is gone. */
  checkSession?: () => Promise<void>
  onSessionEnd?: () => void
}

/**
 * The answer to a batch the server did not run because another job (an import) held its lists past the server's wait:
 * not final, the same op is sent again after {@link BUSY_RETRY_MS}.
 */
export const BUSY = 'BUSY'
export const BUSY_RETRY_MS = 3000

/**
 * The most one batch message may weigh as UTF-8, a little under the server's limit on a message,
 * `req.sync.max-message-size` (8MB, server application.yml): the server closes the socket with 1009 above that, and
 * reads the message no further. A store refuses a heavier batch before queueing it ({@link BATCH_TOO_LARGE}); should a
 * socket still be closed with 1009 (a server set lower), the batch sent first on it fails the same way rather than being
 * sent again after the reconnect.
 */
export const MAX_BATCH_BYTES = 8_000_000
export const BATCH_TOO_LARGE = 'BATCH_TOO_LARGE'
export const BATCH_TOO_LARGE_MESSAGE = '한 번에 보내기에는 내용이 너무 큽니다. 나눠서 붙여 넣으세요.'
/** The close code of a message over the server's limit. */
const TOO_BIG = 1009

/** Whether the text weighs more than {@link MAX_BATCH_BYTES} as UTF-8 (1 to 3 bytes a UTF-16 unit): encoded only near it. */
export function overBatchBudget(text: string): boolean {
  if (text.length > MAX_BATCH_BYTES) return true
  if (text.length * 3 <= MAX_BATCH_BYTES) return false
  return new TextEncoder().encode(text).length > MAX_BATCH_BYTES
}

/** Close codes that mean the HTTP session ended: ours (4401) and Tomcat's own for a closed session (1008). */
const SESSION_ENDED = new Set([4401, 1008])
const BACKOFF_MS = [500, 1000, 2000, 4000]
const BACKOFF_MAX_MS = 10_000
const KEEPALIVE_MS = 5 * 60_000
const ACTIVITY_EVENTS = ['keydown', 'pointerdown', 'wheel'] as const

/** Whether a batch still names a row whose create has not been acked. */
function namesTemp(b: Batch): boolean {
  return (b.edits ?? []).some((e) => e.itemId < 0) || (b.deletes ?? []).some((id) => id < 0)
    || (b.restores ?? []).some((id) => id < 0) || (b.moves ?? []).some((m) => m.itemId < 0 || (m.afterId ?? 0) < 0)
    || (b.creates ?? []).some((c) => (c.afterId ?? 0) < 0)
}

function mapTemp(b: Batch, temp: number, real: number): void {
  const to = (id: number) => (id === temp ? real : id)
  for (const x of b.edits ?? []) x.itemId = to(x.itemId)
  b.deletes = b.deletes?.map(to)
  b.restores = b.restores?.map(to)
  for (const m of b.moves ?? []) {
    m.itemId = to(m.itemId)
    if (m.afterId != null) m.afterId = to(m.afterId)
  }
  for (const c of b.creates ?? []) if (c.afterId != null) c.afterId = to(c.afterId)
}

/** The create was refused: what waited for its row goes; creates placed after it take its anchor. True when empty. */
function dropTemp(b: Batch, temp: number, anchor: number | null): boolean {
  b.edits = b.edits?.filter((x) => x.itemId !== temp)
  b.deletes = b.deletes?.filter((id) => id !== temp)
  b.restores = b.restores?.filter((id) => id !== temp)
  b.moves = b.moves?.filter((m) => m.itemId !== temp && m.afterId !== temp)
  for (const c of b.creates ?? []) if (c.afterId === temp) c.afterId = anchor
  return isEmptyBatch(b)
}

/** Leaves out of a batch what later ones change again: their cells, their moves' rows, the rows they delete. */
function supersede(b: Batch, later: Batch[]): void {
  const cells = new Set<string>()
  const moved = new Set<number>()
  const deleted = new Set<number>()
  for (const l of later) {
    for (const e of l.edits ?? []) cells.add(`${e.itemId}|${e.field}`)
    for (const m of l.moves ?? []) moved.add(m.itemId)
    for (const id of l.deletes ?? []) deleted.add(id)
  }
  if (b.edits) b.edits = b.edits.filter((e) => !cells.has(`${e.itemId}|${e.field}`) && !deleted.has(e.itemId))
  if (b.moves) b.moves = b.moves.filter((m) => !moved.has(m.itemId) && !deleted.has(m.itemId))
}

function isEmptyBatch(b: Batch): boolean {
  return !b.creates?.length && !b.edits?.length && !b.deletes?.length && !b.restores?.length && !b.moves?.length
}

function defaultUrl(): string {
  return `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`
}

/**
 * The app's one WebSocket (/ws). Says hello with the build id, dispatches server messages by type, and reconnects
 * with backoff 0.5s, 1s, 2s, 4s, then 10s. A close with 4401 or 1008 means the session ended: no reconnect, the person
 * is asked to log in again, and the SyncProvider connects again once they have. A connection that closes before opening
 * may be a refused handshake (whose HTTP status a browser cannot read), so the session is checked over REST first. While the user is active the HTTP session is kept alive with
 * GET /api/auth/me every 5 minutes: socket traffic does not refresh it.
 *
 * <p>The outbox: a ListStore that goes away (the user navigates off the list) hands its unanswered batches over, and
 * they go out after each server hello with their op ids until answered (the server dedups by op). Their answers are
 * dropped quietly: the server applied them and the lists get the `items` echo; a {@link BUSY} answer is not an answer,
 * and the op goes out again later. `unsaved` counts these and every batch a live store still owes, so a reload can
 * wait and an unload can warn.
 */
export class SyncSocket implements SocketLike {
  state: SocketState = 'closed'
  private status: SocketStatus = { state: 'closed', reloadAvailable: false, unsaved: 0 }
  private readonly tracked = new Set<string>()
  private readonly outbox = new Map<string, OutboxEntry & { sentOn: number }>()
  private savedWaiters: (() => void)[] = []
  /** Connection generation, and whether this connection's server hello has arrived. */
  private conn = 0
  private greeted = false
  /** The ops of the batches sent on this connection and not answered yet, oldest first: the server reads them in order. */
  private unanswered: string[] = []
  private ws: WebSocket | null = null
  private readonly handlers = new Map<string, Set<(m: ServerMsg) => void>>()
  private readonly stateHandlers = new Set<(s: SocketState) => void>()
  private readonly statusHandlers = new Set<() => void>()
  private barriers: { resolve: () => void; reject: (e: Error) => void }[] = []
  private attempt = 0
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private busyTimer: ReturnType<typeof setTimeout> | null = null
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
    this.checkSession = opts.checkSession ?? checkSession
    this.onSessionEnd = opts.onSessionEnd ?? sessionEnded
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
    if (this.busyTimer) clearTimeout(this.busyTimer)
    this.retryTimer = this.keepAliveTimer = this.busyTimer = null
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
    if (msg.t === 'batch') this.unanswered.push(msg.op)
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

  track(op: string): void {
    this.tracked.add(op)
    this.unsavedChanged()
  }

  untrack(op: string): void {
    if (this.tracked.delete(op)) this.unsavedChanged()
  }

  adopt(entries: OutboxEntry[]): void {
    for (const e of entries) {
      this.tracked.delete(e.op)
      this.outbox.set(e.op, { ...e, sentOn: e.sent && this.state === 'open' ? this.conn : 0 })
    }
    this.flushOutbox()
    this.unsavedChanged()
  }

  pendingFor(list: ListKeyMsg): OutboxEntry[] {
    const out: OutboxEntry[] = []
    for (const { sentOn: _, ...e } of this.outbox.values()) {
      if (e.list.project === list.project && e.list.type === list.type && e.list.parent === list.parent) out.push(structuredClone(e))
    }
    return out
  }

  /** Resolves once no batch is waiting for an answer. */
  whenSaved(): Promise<void> {
    if (this.status.unsaved === 0) return Promise.resolve()
    return new Promise((resolve) => this.savedWaiters.push(resolve))
  }

  /** For useSyncExternalStore: the same object until the state, the reload flag or the unsaved count changes. */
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
      this.conn++
      this.greeted = false
      this.unanswered = []
      ws.send(JSON.stringify({ t: 'hello', build: this.build } satisfies ClientMsg))
      this.setState('open')
    }
    ws.onmessage = (e: MessageEvent) => this.receive(e.data)
    ws.onerror = () => {} // a close event follows
    ws.onclose = (e: CloseEvent) => {
      if (this.ws !== ws) return
      this.ws = null
      this.greeted = false
      this.failBarriers()
      this.setState('closed')
      if (e.code === TOO_BIG) this.tooBig()
      this.closed(e.code, opened)
    }
  }

  /**
   * The server closed the socket over a message too big to read: the batch it was reading is the first one sent and not
   * answered. It is answered here as the server would refuse it, finally (its store fails it, the outbox drops it), so
   * the reconnect sends the ones after it and not it again.
   */
  private tooBig(): void {
    const op = this.unanswered[0]
    this.unanswered = []
    if (op !== undefined) this.handle({ t: 'error', op, code: BATCH_TOO_LARGE, message: BATCH_TOO_LARGE_MESSAGE })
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
    this.handle(m)
  }

  private handle(m: ServerMsg): void {
    if ((m.t === 'ack' || m.t === 'error') && m.op) {
      const at = this.unanswered.indexOf(m.op)
      if (at >= 0) this.unanswered.splice(at, 1)
    }
    if (m.t === 'hello') {
      this.attempt = 0
      this.greeted = true
      if (m.reload && !this.status.reloadAvailable) this.setStatus({ ...this.status, reloadAvailable: true })
      this.flushOutbox()
    } else if (m.t === 'pong') {
      this.barriers.shift()?.resolve()
    } else if (m.t === 'error' && m.code === BUSY && m.op && this.outbox.has(m.op)) {
      this.busy(m.op)
    } else if ((m.t === 'ack' || m.t === 'error') && m.op && this.outbox.has(m.op)) {
      this.settle(m.op, m.t === 'ack' ? m.createdIds ?? [] : [])
    }
    this.handlers.get(m.t)?.forEach((h) => {
      try {
        h(m)
      } catch (e) {
        console.error('sync handler failed', e)
      }
    })
  }

  /** In order, up to the first entry that waits for a real id: a later batch must not overtake an older value. */
  private flushOutbox(): void {
    if (this.state !== 'open' || !this.greeted) return
    for (const e of this.outbox.values()) {
      if (e.sentOn === this.conn) continue
      if (namesTemp(e.batch) || !this.send({ t: 'batch', op: e.op, project: e.project, batch: e.batch })) return
      e.sentOn = this.conn
    }
  }

  /** The server did not run an outbox op (BUSY): it stays, less what later entries change again, and goes out again later. */
  private busy(op: string): void {
    const entries = [...this.outbox.values()]
    const at = entries.findIndex((e) => e.op === op)
    const e = entries[at]
    e.sentOn = 0
    supersede(e.batch, entries.slice(at + 1).map((x) => x.batch))
    if (isEmptyBatch(e.batch) && !e.tempIds.length) {
      this.outbox.delete(op)
      this.unsavedChanged()
      return
    }
    if (this.busyTimer === null) {
      this.busyTimer = setTimeout(() => {
        this.busyTimer = null
        this.flushOutbox()
      }, BUSY_RETRY_MS)
    }
  }

  /** An outbox op was answered (an `error` is final): its creates' temp ids become real ids, or go with a refusal. */
  private settle(op: string, createdIds: (number | null)[]): void {
    const done = this.outbox.get(op)!
    this.outbox.delete(op)
    done.tempIds.forEach((temp, i) => {
      const real = createdIds[i]
      for (const [o, e] of this.outbox) {
        if (real === null || real === undefined) {
          if (dropTemp(e.batch, temp, done.batch.creates?.[i]?.afterId ?? null)) this.outbox.delete(o)
        } else {
          mapTemp(e.batch, temp, real)
        }
      }
    })
    this.flushOutbox()
    this.unsavedChanged()
  }

  private unsavedChanged(): void {
    const n = this.tracked.size + this.outbox.size
    if (n !== this.status.unsaved) this.setStatus({ ...this.status, unsaved: n })
    if (n === 0) this.savedWaiters.splice(0).forEach((r) => r())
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
