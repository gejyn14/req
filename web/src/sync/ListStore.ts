import { ApiError } from '../api/http'
import type { Batch, FieldEdit, ItemDto, LinkView, ListPayload, Move, NewItem } from '../api/types'
import type { ListKeyMsg, MsgOf, OutboxEntry, ServerMsg, SocketLike, SocketState } from './SyncSocket'

/** `${itemId}|${field}`, where field is an address such as `name` or `fields.content`. */
export type CellKey = `${number}|${string}`
export const cellKey = (itemId: number, field: string): CellKey => `${itemId}|${field}`

export interface CellError {
  code: string
  message: string
}

/** The last refused create, delete, restore or move, or a whole batch the server refused. */
export interface Notice extends CellError {
  at: number
}

export interface ListSnapshot {
  /** Live items in list order, with pending edits applied. Temp rows of unacked creates have negative ids. */
  items: ItemDto[]
  byId: Map<number, ItemDto>
  links: LinkView[]
  /** The values of cells whose batch has not been acked yet. */
  pending: Map<CellKey, unknown>
  /** Cells the server refused, for 8 seconds. */
  rejected: Map<CellKey, CellError>
  templateVersion: number
  loaded: boolean
  /** Subscribed and loaded on the current connection: other users' edits arrive live. */
  live: boolean
  error: string | null
  notice: Notice | null
  commentCounts: Record<string, Record<string, number>>
  attachmentCounts: Record<string, number>
}

/** An edit as the UI makes it: `value` goes to the server; `local` (default `value`) shows until the server answers. */
export interface CellEdit extends FieldEdit {
  local?: unknown
}

/** A create; type and parent default to the list's own. */
export interface LocalNewItem {
  type?: string
  parentId?: number | null
  afterId?: number | null
  values?: Record<string, unknown>
}

export interface LocalBatch {
  creates?: LocalNewItem[]
  edits?: CellEdit[]
  deletes?: number[]
  restores?: number[]
  moves?: Move[]
}

export interface ListApi {
  get<T>(path: string): Promise<T>
}

export interface ListStoreOptions {
  project: number
  type: string
  parent?: number | null
  socket: SocketLike
  api: ListApi
}

const CORE_PROPS: Record<string, keyof ItemDto> = {
  code: 'code', name: 'name', biz: 'bizId', system: 'systemId', origin: 'origin', owner: 'ownerId', status: 'status',
}
const FIELDS = 'fields.'

/** The value at a field address. */
export function fieldValue(item: ItemDto, field: string): unknown {
  if (field.startsWith(FIELDS)) return item.fields?.[field.slice(FIELDS.length)]
  const p = CORE_PROPS[field]
  return p ? item[p] : undefined
}

/** A copy of the item with one field address set; null clears a template value. */
export function withField(item: ItemDto, field: string, value: unknown): ItemDto {
  if (field.startsWith(FIELDS)) {
    const fields = { ...item.fields }
    const k = field.slice(FIELDS.length)
    if (value === null || value === undefined) delete fields[k]
    else fields[k] = value
    return { ...item, fields }
  }
  const p = CORE_PROPS[field]
  return p ? { ...item, [p]: value } : item
}

interface PendingBatch {
  op: string
  creates: { tempId: number; wire: NewItem }[]
  edits: CellEdit[]
  deletes: number[]
  restores: number[]
  moves: Move[]
  /** The connection generation it was last sent on; 0 = never sent. */
  sentOn: number
}

/** Sorts after every real sort key (base-62 ASCII): where appended temp rows wait for theirs. */
const END = '￿'
const REJECTED_MS = 8000
const OPEN_WAIT_MS = 2000
const NOTIFY_FALLBACK_MS = 50

/** Temp ids are unique per page, not per store: batches handed to the socket outbox may name them. */
let nextTempId = -1

/** A random UUID without crypto.randomUUID, which needs a secure context (the LAN may serve plain http). */
function newOpId(): string {
  const b = new Uint8Array(16)
  crypto.getRandomValues(b)
  b[6] = (b[6] & 0x0f) | 0x40
  b[8] = (b[8] & 0x3f) | 0x80
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}

/**
 * One live list: the REST payload plus every change the socket pushes, with the user's own edits applied
 * optimistically. The only write path: the grid and panels call {@link applyBatch}. Compatible with
 * useSyncExternalStore (`subscribe`, `getSnapshot`); free of React.
 *
 * <p>Merge rules: a server item replaces the base copy when its version is greater or equal. A pending edit overrides
 * its cell until its op is acked (or refused: then the cell shows the server value and is marked rejected for 8s; an
 * `error` answering the op is final the same way). Creates get negative temp ids; on ack they map to
 * `createdIds` (the sender's echo arrives first, so the temp row is simply dropped when the real row is there).
 * Order: the server's order as loaded; a new or moved item goes among its siblings (same parent) by (sortKey, id).
 *
 * <p>Loading, and again on every reconnect: `sub`, a ping barrier, the REST GET; list messages arriving from the sub
 * until the payload lands are buffered and replayed on top of it; then pending batches are resent with the same ops.
 * Every batch is tracked with the socket until answered; on dispose the unanswered ones go to the socket's outbox.
 */
export class ListStore {
  readonly project: number
  readonly type: string
  readonly parent: number | null
  private readonly socket: SocketLike
  private readonly api: ListApi

  private base = new Map<number, ItemDto>()
  private order: number[] = []
  private newIds = new Set<number>()
  private dirtyGroups = new Set<number | null>()
  private holes = false
  private links = new Map<number, LinkView>()
  private linksArr: LinkView[] = []
  private linksDirty = false
  private readonly batches = new Map<string, PendingBatch>()
  private readonly rejected = new Map<CellKey, CellError>()
  private readonly rejectTimers = new Map<CellKey, ReturnType<typeof setTimeout>>()
  private readonly tempToReal = new Map<number, number>()
  private templateVersion = 0
  private loaded = false
  private error: string | null = null
  private notice: Notice | null = null
  private commentCounts: Record<string, Record<string, number>> = {}
  private attachmentCounts: Record<string, number> = {}

  /** Subscribed and loaded on the current connection: batches go out at once. */
  private live = false
  private conn = 1
  private buffering = false
  private buffer: ServerMsg[] = []
  private syncGen = 0
  private started: Promise<void> | null = null
  private firstLoad: (() => void) | null = null
  /** The wait before loading over REST alone; cleared once a socket load starts. */
  private openWait: ReturnType<typeof setTimeout> | null = null
  private disposed = false

  private snap: ListSnapshot | null = null
  private readonly listeners = new Set<() => void>()
  private notifyPending = false
  private notifyTimer: ReturnType<typeof setTimeout> | null = null
  private notifyFrame: number | null = null
  private readonly offs: (() => void)[]

  constructor(o: ListStoreOptions) {
    this.project = o.project
    this.type = o.type
    this.parent = o.parent ?? null
    this.socket = o.socket
    this.api = o.api
    const s = o.socket
    this.offs = [
      s.on('items', (m) => this.onList(m)),
      s.on('reload', (m) => this.onList(m)),
      s.on('links', (m) => this.onList(m)),
      s.on('template', (m) => this.onList(m)),
      s.on('ack', (m) => this.onOp(m)),
      s.on('error', (m) => this.onOp(m)),
      s.onState((st) => this.onSocketState(st)),
    ]
  }

  // ---- public API

  /** Resolves once the list has loaded (over the socket barrier, or over REST alone if the socket is slow to open). */
  load(): Promise<void> {
    if (this.started) return this.started
    this.started = new Promise<void>((resolve) => {
      this.firstLoad = () => {
        this.clearOpenWait()
        this.firstLoad = null
        resolve()
      }
      if (this.socket.state === 'open') void this.resync()
      else this.openWait = setTimeout(() => {
        this.openWait = null
        void this.fetchOnly()
      }, OPEN_WAIT_MS)
    })
    return this.started
  }

  getSnapshot = (): ListSnapshot => {
    if (this.snap) return this.snap
    this.reorder()
    const pending = new Map<CellKey, unknown>()
    const byItem = new Map<number, [string, unknown][]>()
    const hidden = new Set<number>()
    for (const b of this.batches.values()) {
      for (const e of b.edits) {
        const local = 'local' in e ? e.local : e.value
        pending.set(cellKey(e.itemId, e.field), local)
        let list = byItem.get(e.itemId)
        if (!list) byItem.set(e.itemId, (list = []))
        list.push([e.field, local])
      }
      for (const id of b.deletes) hidden.add(id)
    }
    const items: ItemDto[] = []
    const byId = new Map<number, ItemDto>()
    for (const id of this.order) {
      let it = this.base.get(id)
      if (!it || hidden.has(id)) continue
      const ov = byItem.get(id)
      if (ov) for (const [f, v] of ov) it = withField(it, f, v)
      items.push(it)
      byId.set(id, it)
    }
    if (this.linksDirty) {
      this.linksArr = [...this.links.values()].sort((a, b) => a.id - b.id)
      this.linksDirty = false
    }
    this.snap = {
      items, byId, links: this.linksArr, pending, rejected: new Map(this.rejected), templateVersion: this.templateVersion,
      loaded: this.loaded, live: this.live, error: this.error, notice: this.notice, commentCounts: this.commentCounts,
      attachmentCounts: this.attachmentCounts,
    }
    return this.snap
  }

  subscribe = (cb: () => void): (() => void) => {
    this.listeners.add(cb)
    return () => void this.listeners.delete(cb)
  }

  /** Applies the batch optimistically and sends it (now, or once the list is live); returns its op id. */
  applyBatch(b: LocalBatch): string {
    const op = newOpId()
    const pb: PendingBatch = {
      op,
      creates: [],
      edits: (b.edits ?? []).map((e) => ({ ...e })),
      deletes: [...(b.deletes ?? [])],
      restores: [...(b.restores ?? [])],
      moves: (b.moves ?? []).map((m) => ({ ...m })),
      sentOn: 0,
    }
    for (const c of b.creates ?? []) {
      const tempId = nextTempId--
      const wire: NewItem = {
        type: c.type ?? this.type,
        parentId: c.parentId !== undefined ? c.parentId : this.parent,
        afterId: c.afterId ?? null,
        values: { ...(c.values ?? {}) },
      }
      pb.creates.push({ tempId, wire })
      this.addTempRow(tempId, wire)
    }
    this.batches.set(op, pb)
    this.socket.track(op)
    this.send(pb)
    this.changed(true)
    return op
  }

  /** The temp ids given to a pending batch's creates, in order. */
  tempIdsOf(op: string): number[] {
    return this.batches.get(op)?.creates.map((c) => c.tempId) ?? []
  }

  /** The server id of a row, following a temp id once its create has been acked; null while unknown. */
  realIdOf(id: number): number | null {
    return id >= 0 ? id : this.tempToReal.get(id) ?? null
  }

  /** Loads the list again (as on a `reload` message). */
  refetch(): Promise<void> {
    const gen = ++this.syncGen
    this.buffering = true
    return this.fetchAndReplay(gen).then(() => {})
  }

  /** Stops listening; batches the server has not answered go on through the socket's outbox. */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.offs.forEach((off) => off())
    this.clearOpenWait()
    const open = this.socket.state === 'open'
    const entries: OutboxEntry[] = [...this.batches.values()].map((pb) => ({
      op: pb.op, project: this.project, batch: this.wire(pb), tempIds: pb.creates.map((c) => c.tempId),
      sent: open && pb.sentOn === this.conn,
    }))
    this.batches.clear()
    if (entries.length) this.socket.adopt(entries)
    if (open) this.socket.send({ t: 'unsub', ...this.key() })
    this.rejectTimers.forEach((t) => clearTimeout(t))
    this.rejectTimers.clear()
    if (this.notifyTimer) clearTimeout(this.notifyTimer)
    if (this.notifyFrame !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this.notifyFrame)
    this.listeners.clear()
    this.firstLoad?.()
  }

  // ---- loading

  private key(): ListKeyMsg {
    return { project: this.project, type: this.type, parent: this.parent }
  }

  private listUrl(): string {
    const parent = this.parent === null ? '' : `&parent=${this.parent}`
    return `/api/projects/${this.project}/items?type=${encodeURIComponent(this.type)}${parent}`
  }

  private onSocketState(s: SocketState): void {
    if (this.disposed) return
    if (s === 'open') {
      this.conn++
      if (this.started) void this.resync()
    } else if (this.live) {
      this.live = false
      this.changed()
    }
  }

  private clearOpenWait(): void {
    if (this.openWait) clearTimeout(this.openWait)
    this.openWait = null
  }

  /** sub → barrier → GET → replay what arrived meanwhile → resend pending batches with their op ids. */
  private async resync(): Promise<void> {
    const gen = ++this.syncGen
    this.clearOpenWait() // the socket load wins over the REST-only fallback
    this.live = false
    // Anything buffered on an earlier connection predates this sub; only the answers to our ops still matter.
    this.buffer = this.buffer.filter((m) => m.t === 'ack' || m.t === 'error')
    this.buffering = true
    let subscribed = this.socket.send({ t: 'sub', ...this.key() })
    if (subscribed) {
      try {
        await this.socket.barrier()
      } catch {
        subscribed = false
      }
    }
    if (!subscribed) {
      if (gen === this.syncGen) {
        this.buffering = false
        if (!this.loaded) void this.fetchOnly() // show the list even if the socket keeps failing
      }
      return
    }
    if (gen !== this.syncGen || this.disposed) return
    if (!(await this.fetchAndReplay(gen))) return
    this.live = true
    for (const pb of this.batches.values()) this.send(pb)
    this.changed()
    this.firstLoad?.()
  }

  /** False when a newer load took over. */
  private async fetchAndReplay(gen: number): Promise<boolean> {
    let payload: ListPayload | null = null
    try {
      payload = await this.api.get<ListPayload>(this.listUrl())
    } catch (e) {
      if (gen !== this.syncGen || this.disposed) return false
      this.error = e instanceof ApiError ? e.message : '목록을 불러오지 못했습니다.'
    }
    if (gen !== this.syncGen || this.disposed) return false
    if (payload) {
      this.applyPayload(payload)
      this.loaded = true
      this.error = null
    }
    const msgs = this.buffer
    this.buffer = []
    this.buffering = false
    let reloadAgain = false
    for (const m of msgs) {
      if (m.t === 'reload') reloadAgain = true
      else this.apply(m)
    }
    this.changed()
    if (reloadAgain) void this.refetch()
    return true
  }

  /** REST only, while the socket is not open. A socket load under way or done wins: its payload is newer. */
  private async fetchOnly(): Promise<void> {
    if (this.buffering || this.live) return
    const gen = this.syncGen
    const superseded = () => gen !== this.syncGen || this.buffering || this.live || this.disposed
    try {
      const p = await this.api.get<ListPayload>(this.listUrl())
      if (superseded()) return
      this.applyPayload(p)
      this.loaded = true
      this.error = null
    } catch (e) {
      if (superseded()) return
      this.error = e instanceof ApiError ? e.message : '목록을 불러오지 못했습니다.'
    }
    this.changed()
    this.firstLoad?.()
  }

  private applyPayload(p: ListPayload): void {
    const base = new Map<number, ItemDto>()
    const order: number[] = []
    for (const it of p.items) {
      base.set(it.id, it)
      order.push(it.id)
    }
    this.newIds = new Set()
    this.dirtyGroups = new Set()
    for (const [id, it] of this.base) {
      if (id >= 0) continue // temp rows of creates still waiting for their ack stay
      base.set(id, it)
      this.newIds.add(id)
      this.dirtyGroups.add(it.parentId)
    }
    this.base = base
    this.order = order
    this.holes = false
    this.links = new Map((p.links ?? []).map((l) => [l.id, l]))
    this.linksDirty = true
    this.templateVersion = p.templateVersion
    this.commentCounts = p.commentCounts ?? {}
    this.attachmentCounts = p.attachmentCounts ?? {}
  }

  // ---- server messages

  private isMine(m: ServerMsg): boolean {
    switch (m.t) {
      case 'items':
      case 'reload':
        return m.project === this.project && m.type === this.type && (m.parent ?? null) === this.parent
      case 'template':
        return m.project === this.project && m.type === this.type
      default:
        return m.t === 'links'
    }
  }

  private onList(m: ServerMsg): void {
    if (this.disposed || !this.isMine(m)) return
    if (this.buffering) {
      this.buffer.push(m)
      return
    }
    if (m.t === 'reload') {
      void this.refetch()
      return
    }
    this.apply(m)
    this.changed()
  }

  /** Answers to our own ops; while a load is replaying they wait their turn behind the buffered list messages. */
  private onOp(m: MsgOf<'ack'> | MsgOf<'error'>): void {
    if (this.disposed || !m.op || !this.batches.has(m.op)) return
    if (this.buffering) {
      this.buffer.push(m)
      return
    }
    this.apply(m)
    this.changed()
  }

  private apply(m: ServerMsg): void {
    switch (m.t) {
      case 'items':
        for (const it of m.items) this.upsert(it)
        for (const id of m.deleted) this.removeItem(id)
        break
      case 'links':
        for (const l of m.added) if (l.from.type === this.type || l.to.type === this.type) this.links.set(l.id, l)
        for (const id of m.removed) this.links.delete(id)
        this.linksDirty = true
        break
      case 'template':
        this.templateVersion = m.version
        break
      case 'ack':
        this.ackBatch(m)
        break
      case 'error':
        this.failBatch(m)
        break
    }
  }

  private upsert(it: ItemDto): void {
    const cur = this.base.get(it.id)
    if (cur && it.version < cur.version) return
    this.base.set(it.id, it)
    if (!cur) {
      this.newIds.add(it.id)
      this.dirtyGroups.add(it.parentId)
    } else if (cur.sortKey !== it.sortKey || cur.parentId !== it.parentId) {
      this.dirtyGroups.add(cur.parentId)
      this.dirtyGroups.add(it.parentId)
    }
  }

  private removeItem(id: number): void {
    if (this.base.delete(id)) this.holes = true
    this.newIds.delete(id)
  }

  // ---- batches

  private addTempRow(tempId: number, wire: NewItem): void {
    const after = wire.afterId == null ? undefined : this.base.get(wire.afterId)
    let it: ItemDto = {
      id: tempId, type: wire.type, code: '', name: null, bizId: null, systemId: null, origin: 'CURRENT', ownerId: null,
      status: null, parentId: wire.parentId ?? null, sortKey: after ? after.sortKey : END, fields: {}, version: -1,
      updatedBy: 0, updatedAt: '',
    }
    for (const [f, v] of Object.entries(wire.values ?? {})) it = withField(it, f, v)
    this.base.set(tempId, it)
    this.newIds.add(tempId)
    this.dirtyGroups.add(it.parentId)
  }

  /** A batch naming a row whose create has not been acked waits for the real id. */
  private unresolved(pb: PendingBatch): boolean {
    return pb.edits.some((e) => e.itemId < 0) || pb.deletes.some((id) => id < 0) || pb.restores.some((id) => id < 0)
      || pb.moves.some((m) => m.itemId < 0 || (m.afterId ?? 0) < 0) || pb.creates.some((c) => (c.wire.afterId ?? 0) < 0)
  }

  /** The batch as the server takes it: fresh objects, no empty lists. */
  private wire(pb: PendingBatch): Batch {
    const batch: Batch = {}
    if (pb.creates.length) batch.creates = pb.creates.map((c) => ({ ...c.wire, values: { ...c.wire.values } }))
    if (pb.edits.length) batch.edits = pb.edits.map(({ itemId, field, value }) => ({ itemId, field, value }))
    if (pb.deletes.length) batch.deletes = [...pb.deletes]
    if (pb.restores.length) batch.restores = [...pb.restores]
    if (pb.moves.length) batch.moves = pb.moves.map((m) => ({ ...m }))
    return batch
  }

  private send(pb: PendingBatch): void {
    if (!this.live || pb.sentOn === this.conn || this.unresolved(pb)) return
    if (this.socket.send({ t: 'batch', op: pb.op, project: this.project, batch: this.wire(pb) })) pb.sentOn = this.conn
  }

  private forget(op: string): void {
    this.batches.delete(op)
    this.socket.untrack(op)
  }

  private ackBatch(m: MsgOf<'ack'>): void {
    const pb = this.batches.get(m.op)
    if (!pb) return
    this.forget(m.op)
    const createdIds = m.createdIds ?? []
    pb.creates.forEach((c, i) => {
      const real = createdIds[i]
      if (real === null || real === undefined) this.dropTemp(c.tempId, c.wire.afterId ?? null)
      else this.mapTemp(c.tempId, real)
    })
    const refusedRows = new Set<number>()
    for (const r of m.rejected ?? []) {
      const id = r.itemId ?? (r.createIndex === null ? null : createdIds[r.createIndex] ?? null)
      if (id !== null && r.field) {
        this.markRejected(cellKey(id, r.field), r)
      } else {
        if (r.itemId !== null) refusedRows.add(r.itemId)
        this.setNotice(r)
      }
    }
    for (const id of pb.deletes) if (!refusedRows.has(id)) this.removeItem(id) // normally the echo already did
    for (const b of this.batches.values()) this.send(b) // those that waited for these ids
  }

  /** An `error` answering an op is final: the server's op dedup would give the same error again. */
  private failBatch(m: MsgOf<'error'>): void {
    const pb = m.op ? this.batches.get(m.op) : undefined
    if (!pb) return
    this.forget(pb.op)
    for (const c of pb.creates) this.dropTemp(c.tempId, c.wire.afterId ?? null)
    for (const e of pb.edits) if (e.itemId >= 0) this.markRejected(cellKey(e.itemId, e.field), m)
    this.setNotice(m)
  }

  private mapTemp(temp: number, real: number): void {
    this.tempToReal.set(temp, real)
    this.reorder()
    const row = this.base.get(temp)
    this.base.delete(temp)
    const at = this.order.indexOf(temp)
    if (row && !this.base.has(real)) {
      // No echo (yet): keep the row in place under its real id; version -1 lets any server copy replace it.
      this.base.set(real, { ...row, id: real })
      if (at >= 0) this.order[at] = real
    } else if (at >= 0) {
      this.order.splice(at, 1)
    }
    for (const b of this.batches.values()) {
      for (const e of b.edits) if (e.itemId === temp) e.itemId = real
      b.deletes = b.deletes.map((id) => (id === temp ? real : id))
      b.restores = b.restores.map((id) => (id === temp ? real : id))
      for (const mv of b.moves) {
        if (mv.itemId === temp) mv.itemId = real
        if (mv.afterId === temp) mv.afterId = real
      }
      for (const c of b.creates) if (c.wire.afterId === temp) c.wire.afterId = real
    }
    const prefix = `${temp}|`
    for (const [k, v] of [...this.rejected]) {
      if (!k.startsWith(prefix)) continue
      this.clearRejected(k)
      this.markRejected(cellKey(real, k.slice(prefix.length)), v)
    }
  }

  /**
   * The create was refused: the row goes, and so do edits still waiting for it. Creates placed after it take its own
   * anchor instead, so their rows are not lost.
   */
  private dropTemp(temp: number, anchor: number | null): void {
    this.removeItem(temp)
    for (const [op, b] of [...this.batches]) {
      b.edits = b.edits.filter((e) => e.itemId !== temp)
      b.deletes = b.deletes.filter((id) => id !== temp)
      b.restores = b.restores.filter((id) => id !== temp)
      b.moves = b.moves.filter((mv) => mv.itemId !== temp && mv.afterId !== temp)
      for (const c of b.creates) if (c.wire.afterId === temp) c.wire.afterId = anchor
      if (!b.creates.length && !b.edits.length && !b.deletes.length && !b.restores.length && !b.moves.length) this.forget(op)
    }
  }

  private markRejected(key: CellKey, e: CellError): void {
    this.clearRejected(key)
    this.rejected.set(key, { code: e.code, message: e.message })
    this.rejectTimers.set(key, setTimeout(() => {
      this.rejectTimers.delete(key)
      this.rejected.delete(key)
      this.changed()
    }, REJECTED_MS))
  }

  private clearRejected(key: CellKey): void {
    const t = this.rejectTimers.get(key)
    if (t) clearTimeout(t)
    this.rejectTimers.delete(key)
    this.rejected.delete(key)
  }

  private setNotice(e: CellError): void {
    this.notice = { code: e.code, message: e.message, at: Date.now() }
  }

  // ---- order

  /** (sortKey, id) among siblings; a temp row sits right after its anchor row, behind real rows sharing that key. */
  private readonly compare = (a: number, b: number): number => {
    const ka = this.base.get(a)!.sortKey
    const kb = this.base.get(b)!.sortKey
    if (ka !== kb) return ka < kb ? -1 : 1
    const ta = a < 0 ? 1 : 0
    const tb = b < 0 ? 1 : 0
    if (ta !== tb) return ta - tb
    return ta ? b - a : a - b
  }

  /**
   * Keeps the loaded order and its parent grouping (the server orders a flat child list by its parents, whose sort
   * keys the client does not have); only groups with new or moved items are re-sorted, and a new group goes last.
   */
  private reorder(): void {
    if (!this.dirtyGroups.size && !this.newIds.size && !this.holes) return
    const groups = new Map<number | null, number[]>()
    const seen = new Set<number>()
    const add = (id: number) => {
      const it = this.base.get(id)
      if (!it || seen.has(id)) return
      seen.add(id)
      let g = groups.get(it.parentId)
      if (!g) groups.set(it.parentId, (g = []))
      g.push(id)
    }
    for (const id of this.order) add(id)
    for (const id of this.newIds) add(id)
    for (const [parent, ids] of groups) if (this.dirtyGroups.has(parent)) ids.sort(this.compare)
    this.order = groups.size === 1 ? groups.values().next().value! : ([] as number[]).concat(...groups.values())
    this.newIds.clear()
    this.dirtyGroups.clear()
    this.holes = false
  }

  // ---- notification

  /** Coalesces to one notification per frame (an echo and its ack land together); `now` for the user's own edits. */
  private changed(now = false): void {
    this.snap = null
    if (now) {
      this.notifyPending = false
      this.listeners.forEach((l) => l())
      return
    }
    if (this.notifyPending) return
    this.notifyPending = true
    const fire = () => {
      if (!this.notifyPending) return
      this.notifyPending = false
      if (this.notifyTimer) clearTimeout(this.notifyTimer)
      if (this.notifyFrame !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this.notifyFrame)
      this.notifyTimer = null
      this.notifyFrame = null
      this.listeners.forEach((l) => l())
    }
    this.notifyFrame = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(fire) : null
    this.notifyTimer = setTimeout(fire, NOTIFY_FALLBACK_MS)
  }
}
