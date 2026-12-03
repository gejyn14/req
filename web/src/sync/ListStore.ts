import { ApiError } from '../api/http'
import { resolveLinks, type ResolvedLink } from '../api/links'
import type { AnalysisMark, Batch, FieldEdit, ItemDto, ItemLabel, LinkCellEdit, LinkCellRestore, LinkCellsAnswer, LinkSet, LinkView, ListPayload, Move, NewItem } from '../api/types'
import { fieldValue, withField } from './fields'
import {
  BATCH_TOO_LARGE, BATCH_TOO_LARGE_MESSAGE, BUSY, BUSY_RETRY_MS, overBatchBudget, type ListKeyMsg, type MsgOf, type OutboxEntry, type ServerMsg,
  type SocketLike, type SocketState,
} from './SyncSocket'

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
  links: ResolvedLink[]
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
  /**
   * Open comment threads by item id, then field address (`_row`: the row's own). A `comments` message whose counts
   * differ replaces one item's entry and gives a new map (the other entries kept), so cells that show it draw again;
   * one with the same counts (a reply, an edit) leaves the snapshot as it was: see {@link ListStore.watchComments}.
   */
  commentCounts: ReadonlyMap<number, Readonly<Record<string, number>>>
  /**
   * The item's own attachments not removed, by item id (none: no entry). Like `commentCounts`: a changed count gives a
   * new map, the same count leaves the snapshot as it was (see {@link ListStore.watchAttachments}).
   */
  attachmentCounts: ReadonlyMap<number, number>
  /**
   * Open 영향확인 flags by item id (none: no entry). An `impact` message replaces the counts of the ids it names and, when
   * any changed, gives a new map; each id it names is also a `flow` for {@link ListStore.watchFlow} (its reasons changed).
   */
  impactCounts: ReadonlyMap<number, number>
  /**
   * 현행 분석 marks by item id (an item no import wrote or proposed: no entry). An `analysis` message replaces the marks of
   * the ids it names and gives a new map.
   */
  analysis: ReadonlyMap<number, AnalysisMark>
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
  post<T>(path: string, body?: unknown): Promise<T>
}

export interface ListStoreOptions {
  project: number
  type: string
  parent?: number | null
  socket: SocketLike
  api: ListApi
  /**
   * One item of the type, not its whole list (the item page; a detail panel for an item outside the list shown): it
   * loads that item and its links alone, subscribes to the type's list (every item of a child type is sent there too)
   * and takes only that item's messages. `parent` is ignored.
   */
  itemId?: number
}

const GONE = '삭제되었거나 없는 항목입니다.'

export { fieldValue, withField } from './fields'

/**
 * A batch another store of this list handed to the socket's outbox: shown until it is answered. Its creates are temp
 * rows here too; restores are not shown (this store has no copy of a deleted row: it comes back with the echo).
 */
interface ForeignBatch {
  creates: { tempId: number; afterId: number | null }[]
  edits: { itemId: number; field: string; value: unknown }[]
  deletes: number[]
  moves: Move[]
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

/** Leaves out of a batch what later ones change again: their cells, their moves' rows, the rows they delete. */
function supersede(pb: PendingBatch, later: PendingBatch[]): void {
  const cells = new Set<string>()
  const moved = new Set<number>()
  const deleted = new Set<number>()
  for (const b of later) {
    for (const e of b.edits) cells.add(cellKey(e.itemId, e.field))
    for (const mv of b.moves) moved.add(mv.itemId)
    for (const id of b.deletes) deleted.add(id)
  }
  pb.edits = pb.edits.filter((e) => !cells.has(cellKey(e.itemId, e.field)) && !deleted.has(e.itemId))
  pb.moves = pb.moves.filter((mv) => !moved.has(mv.itemId) && !deleted.has(mv.itemId))
}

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
  /** Set for a store of one item (ListStoreOptions.itemId). */
  readonly itemId: number | null
  private readonly socket: SocketLike
  private readonly api: ListApi

  private base = new Map<number, ItemDto>()
  private order: number[] = []
  private newIds = new Set<number>()
  private dirtyGroups = new Set<number | null>()
  private holes = false
  private links = new Map<number, ResolvedLink>()
  private linksArr: ResolvedLink[] = []
  private linksDirty = false
  private readonly batches = new Map<string, PendingBatch>()
  private readonly rejected = new Map<CellKey, CellError>()
  /** Link cells sent and not yet answered: the text typed, shown until the answer. */
  private readonly linkPending = new Map<CellKey, string>()
  private readonly rejectTimers = new Map<CellKey, ReturnType<typeof setTimeout>>()
  private readonly tempToReal = new Map<number, number>()
  /** Temp ids whose create the server refused. */
  private readonly droppedTemps = new Set<number>()
  private foreign = new Map<string, ForeignBatch>()
  /** The temp rows of outbox creates. */
  private foreignTemps = new Set<number>()
  private readonly tempListeners = new Set<(temp: number, real: number | null) => void>()
  private readonly settleListeners = new Set<(op: string, rejectedCells: number, codes: readonly string[], messages: readonly string[]) => void>()
  private readonly commentWatchers = new Set<(itemId: number) => void>()
  private readonly attachmentWatchers = new Set<(itemId: number) => void>()
  private readonly flowWatchers = new Set<(itemId: number) => void>()
  private templateVersion = 0
  private loaded = false
  private error: string | null = null
  private notice: Notice | null = null
  /** Sends the batches answered BUSY again. */
  private busyTimer: ReturnType<typeof setTimeout> | null = null
  private commentCounts: ReadonlyMap<number, Readonly<Record<string, number>>> = new Map()
  private attachmentCounts: ReadonlyMap<number, number> = new Map()
  private impactCounts: ReadonlyMap<number, number> = new Map()
  private analysis: ReadonlyMap<number, AnalysisMark> = new Map()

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
    this.itemId = o.itemId ?? null
    this.parent = this.itemId === null ? o.parent ?? null : null
    this.socket = o.socket
    this.api = o.api
    const s = o.socket
    this.offs = [
      s.on('items', (m) => this.onList(m)),
      s.on('reload', (m) => this.onList(m)),
      s.on('links', (m) => this.onList(m)),
      s.on('template', (m) => this.onList(m)),
      s.on('comments', (m) => this.onList(m)),
      s.on('attachments', (m) => this.onList(m)),
      s.on('flow', (m) => this.onList(m)),
      s.on('impact', (m) => this.onList(m)),
      s.on('analysis', (m) => this.onList(m)),
      s.on('ack', (m) => this.onOp(m)),
      s.on('error', (m) => this.onOp(m)),
      s.onState((st) => this.onSocketState(st)),
    ]
    this.readForeign()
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
    const overlay = (itemId: number, field: string, local: unknown) => {
      pending.set(cellKey(itemId, field), local)
      let list = byItem.get(itemId)
      if (!list) byItem.set(itemId, (list = []))
      list.push([field, local])
    }
    const moves: Move[] = []
    for (const f of this.foreign.values()) { // older than any batch of this store
      for (const e of f.edits) overlay(e.itemId, e.field, e.value)
      for (const id of f.deletes) hidden.add(id)
      moves.push(...f.moves)
    }
    for (const b of this.batches.values()) {
      for (const e of b.edits) overlay(e.itemId, e.field, 'local' in e ? e.local : e.value)
      for (const id of b.deletes) hidden.add(id)
      moves.push(...b.moves)
    }
    for (const [k, text] of this.linkPending) pending.set(k, text)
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
    if (moves.length) showMoves(items, moves)
    if (this.linksDirty) {
      this.linksArr = [...this.links.values()].sort((a, b) => a.id - b.id)
      this.linksDirty = false
    }
    this.snap = {
      items, byId, links: this.linksArr, pending, rejected: new Map(this.rejected), templateVersion: this.templateVersion,
      loaded: this.loaded, live: this.live, error: this.error, notice: this.notice, commentCounts: this.commentCounts,
      attachmentCounts: this.attachmentCounts, impactCounts: this.impactCounts, analysis: this.analysis,
    }
    return this.snap
  }

  subscribe = (cb: () => void): (() => void) => {
    this.listeners.add(cb)
    return () => void this.listeners.delete(cb)
  }

  /**
   * Link cells (F22) in one request (POST link-cells): each cell's codes become the item's links of its column. Each
   * cell shows its text as pending until the answer, whose links apply at once (the socket's echo is the same); a
   * refused cell is marked with its reason. Null when the request failed whole: every cell marked, the notice says why.
   */
  applyLinkCells(cells: LinkCellEdit[]): Promise<LinkCellsAnswer | null> {
    return this.sendLinkCells('link-cells', cells, cells)
  }

  /** 되돌리기 of removed links: the other ends by id, linked again in one request (POST link-cells/restore). */
  restoreLinks(cells: LinkCellRestore[]): Promise<LinkCellsAnswer | null> {
    return this.sendLinkCells('link-cells/restore', cells, [])
  }

  private async sendLinkCells(path: string, cells: object[], shown: LinkCellEdit[]): Promise<LinkCellsAnswer | null> {
    for (const c of shown) {
      const k = cellKey(c.itemId, c.column)
      this.clearRejected(k)
      this.linkPending.set(k, c.text)
    }
    if (shown.length) this.changed()
    try {
      const answer = await this.api.post<LinkCellsAnswer>(`/api/projects/${this.project}/${path}`, { cells })
      this.applyLinks(answer.links.added, answer.links.removed, answer.links.ends)
      for (const c of answer.cells) if (c.error) this.markRejected(cellKey(c.itemId, c.column), c.error)
      return answer
    } catch (e) {
      const why: CellError = e instanceof ApiError ? { code: e.code, message: e.message } : { code: 'NETWORK', message: '연결을 저장하지 못했습니다. 잠시 뒤 다시 해 보세요.' }
      for (const c of shown) this.markRejected(cellKey(c.itemId, c.column), why)
      this.setNotice(why)
      return null
    } finally {
      for (const c of shown) {
        const k = cellKey(c.itemId, c.column)
        if (this.linkPending.get(k) === c.text) this.linkPending.delete(k)
      }
      if (!this.disposed) this.changed()
    }
  }

  /**
   * Applies the batch optimistically and sends it (now, or once the list is live; in order, so a batch waiting for a
   * created row's real id holds back the ones after it); returns its op id. A temp id already acked is replaced by its
   * real id, and one the store does not know (refused, or never made here) is left out, so nothing waits forever.
   * A batch whose message would weigh more than the server reads (MAX_BATCH_BYTES) is refused whole: null, nothing
   * applied or queued, and the notice says so.
   */
  applyBatch(b: LocalBatch): string | null {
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
    // A store that is gone (an edit committed while its grid unmounts): the outbox takes the batch, as on dispose.
    const known = this.disposed
      ? (id: number) => !this.droppedTemps.has(id)
      : (id: number) => this.pendingTemp(id) || this.foreignTemps.has(id)
    this.resolveTemps(pb, known)
    for (const c of b.creates ?? []) {
      const wire: NewItem = {
        type: c.type ?? this.type,
        parentId: c.parentId !== undefined ? c.parentId : this.parent,
        afterId: this.resolveAnchor(c.afterId ?? null, known),
        values: { ...(c.values ?? {}) },
      }
      pb.creates.push({ tempId: nextTempId--, wire })
    }
    if (overBatchBudget(JSON.stringify({ t: 'batch', op, project: this.project, batch: this.wire(pb) }))) {
      this.setNotice({ code: BATCH_TOO_LARGE, message: BATCH_TOO_LARGE_MESSAGE })
      this.changed()
      return null
    }
    if (this.disposed) {
      if (!isEmpty(pb)) this.socket.adopt([this.outboxEntry(pb, false)])
      return op
    }
    for (const c of pb.creates) this.addTempRow(c.tempId, c.wire)
    this.batches.set(op, pb)
    this.socket.track(op)
    this.flush()
    this.changed(true)
    return op
  }

  /** The value the server last sent for a cell, under this client's pending edits; undefined for an unknown row. */
  serverValue(itemId: number, field: string): unknown {
    const it = this.base.get(itemId)
    return it ? fieldValue(it, field) : undefined
  }

  /** Called when an ack gives a temp id its real id, or (null) when the server refused the create. */
  onTempMapped(cb: (temp: number, real: number | null) => void): () => void {
    this.tempListeners.add(cb)
    return () => void this.tempListeners.delete(cb)
  }

  /**
   * Called once each of this store's batches is answered (ack or error), after its values are in, with how many of its
   * cells the server refused (every edit of a batch refused as a whole) and the code and message of each.
   */
  onSettled(cb: (op: string, rejectedCells: number, codes: readonly string[], messages: readonly string[]) => void): () => void {
    this.settleListeners.add(cb)
    return () => void this.settleListeners.delete(cb)
  }

  /**
   * Called on every `comments` message of the list (of the item, in single-item mode), its counts changed or not: a
   * reply or an edit leaves them as they were, so the snapshot does not change, but the threads shown are stale.
   */
  watchComments = (cb: (itemId: number) => void): (() => void) => {
    this.commentWatchers.add(cb)
    return () => void this.commentWatchers.delete(cb)
  }

  /**
   * Called on every `attachments` message of the list (of the item, in single-item mode), its count changed or not: a
   * file swapped for another (one removed, one added) can leave the count as it was while the files shown are stale.
   */
  watchAttachments = (cb: (itemId: number) => void): (() => void) => {
    this.attachmentWatchers.add(cb)
    return () => void this.attachmentWatchers.delete(cb)
  }

  /**
   * Called on every `flow` message of the list (of the item, in single-item mode), and for each item an `impact` message
   * names: that item's round or 영향확인 reasons changed.
   */
  watchFlow = (cb: (itemId: number) => void): (() => void) => {
    this.flowWatchers.add(cb)
    return () => void this.flowWatchers.delete(cb)
  }

  /** The temp ids given to a pending batch's creates, in order. */
  tempIdsOf(op: string): number[] {
    return this.batches.get(op)?.creates.map((c) => c.tempId) ?? []
  }

  /** The server id of a row, following a temp id once its create has been acked; null while unknown. */
  realIdOf(id: number): number | null {
    return id >= 0 ? id : this.tempToReal.get(id) ?? null
  }

  /**
   * Loads the list again (as on a `reload` message). A barrier runs with the GET: the server sends a big batch's sender
   * `reload` and then its ack, and that ack must be replayed with the payload, or the pasted rows would show twice (temp
   * and real) and pending cells would drop for a moment.
   */
  refetch(): Promise<void> {
    const gen = ++this.syncGen
    this.buffering = true
    const answered = this.socket.state === 'open' ? this.socket.barrier().catch(() => {}) : Promise.resolve()
    return this.fetchAndReplay(gen, answered).then(() => {})
  }

  /** Stops listening; batches the server has not answered go on through the socket's outbox. */
  dispose(): void {
    if (this.disposed) return
    // Answers parked behind a refetch would go with the buffer, and the outbox would then wait for them forever.
    const parked = this.buffer.filter((m) => m.t === 'ack' || m.t === 'error')
    this.buffer = []
    this.buffering = false
    for (const m of parked) this.apply(m)
    this.disposed = true
    this.offs.forEach((off) => off())
    this.clearOpenWait()
    const open = this.socket.state === 'open'
    const entries = [...this.batches.values()].map((pb) => this.outboxEntry(pb, open && pb.sentOn === this.conn))
    this.batches.clear()
    if (entries.length) this.socket.adopt(entries)
    if (open) this.socket.send({ t: 'unsub', ...this.key() })
    this.rejectTimers.forEach((t) => clearTimeout(t))
    this.rejectTimers.clear()
    if (this.busyTimer !== null) clearTimeout(this.busyTimer)
    this.busyTimer = null
    if (this.notifyTimer) clearTimeout(this.notifyTimer)
    if (this.notifyFrame !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this.notifyFrame)
    this.listeners.clear()
    this.tempListeners.clear()
    this.settleListeners.clear()
    this.commentWatchers.clear()
    this.attachmentWatchers.clear()
    this.flowWatchers.clear()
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

  /**
   * The list, or for one item that item, its links, its comment counts, its attachment count and its 영향확인 count (a
   * deleted item's links are a 404: it loads as none; counts that fail to load show as none).
   */
  private async fetchPayload(): Promise<ListPayload> {
    const id = this.itemId
    if (id === null) return this.api.get<ListPayload>(this.listUrl())
    const [item, links, counts, files, flags, mark] = await Promise.all([
      this.api.get<ItemDto>(`/api/items/${id}`),
      this.api.get<LinkSet>(`/api/items/${id}/links`).catch((e: unknown) => {
        if (e instanceof ApiError && e.status === 404) return null
        throw e
      }),
      this.api.get<Record<string, number>>(`/api/items/${id}/comment-counts`).catch(() => ({})),
      this.api.get<{ count: number }>(`/api/items/${id}/attachment-count`).then((r) => r.count, () => 0),
      this.api.get<{ count: number }>(`/api/items/${id}/impact-count`).then((r) => r.count, () => 0),
      this.api.get<{ unreviewed: boolean; proposals: Record<string, unknown> } | undefined>(`/api/items/${id}/analysis`).catch(() => undefined),
    ])
    if (links === null) throw new ApiError(404, 'NOT_FOUND', GONE)
    return {
      templateVersion: this.templateVersion, items: [item], links: links.links, ends: links.ends,
      commentCounts: Object.keys(counts).length ? { [id]: counts } : {},
      attachmentCounts: files > 0 ? { [id]: files } : {}, impactCounts: flags > 0 ? { [id]: flags } : {},
      analysis: {
        unreviewed: mark?.unreviewed ? [id] : [],
        proposals: mark && Object.keys(mark.proposals).length ? { [id]: mark.proposals } : {},
      },
    }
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
    this.flush()
    this.changed()
    this.firstLoad?.()
  }

  /** False when a newer load took over. `answered` resolves once answers already on their way are in the buffer. */
  private async fetchAndReplay(gen: number, answered: Promise<void> = Promise.resolve()): Promise<boolean> {
    let payload: ListPayload | null = null
    try {
      payload = await this.fetchPayload()
    } catch (e) {
      if (gen !== this.syncGen || this.disposed) return false
      this.loadFailed(e)
    }
    await answered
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
      const p = await this.fetchPayload()
      if (superseded()) return
      this.applyPayload(p)
      this.loaded = true
      this.error = null
    } catch (e) {
      if (superseded()) return
      this.loadFailed(e)
    }
    this.changed()
    this.firstLoad?.()
  }

  private loadFailed(e: unknown): void {
    this.error = e instanceof ApiError ? e.message : '목록을 불러오지 못했습니다. 새로 고쳐 보세요.'
    if (this.itemId !== null && e instanceof ApiError && e.status === 404) {
      this.error = GONE
      this.base.delete(this.itemId)
      this.order = []
      this.loaded = true
    }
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
    this.links = new Map(resolveLinks(p.links ?? [], p.ends ?? []).map((l) => [l.id, l]))
    this.linksDirty = true
    this.templateVersion = p.templateVersion
    this.commentCounts = new Map(Object.entries(p.commentCounts ?? {}).map(([id, c]) => [Number(id), c]))
    this.attachmentCounts = new Map(Object.entries(p.attachmentCounts ?? {}).map(([id, n]) => [Number(id), n]))
    this.impactCounts = new Map(Object.entries(p.impactCounts ?? {}).map(([id, n]) => [Number(id), n]))
    this.analysis = analysisMarks(p.analysis)
    this.readForeign()
  }

  /**
   * The batches of this list still in the socket's outbox, as the store that made them showed them. Their creates
   * become temp rows (placed again each time, after their anchors as now loaded); rows of creates answered meanwhile
   * go, as the payload or the echo has them.
   */
  private readForeign(): void {
    const id = (x: number) => this.tempToReal.get(x) ?? x
    const temps = new Set<number>()
    const one = this.itemId
    if (one !== null) { // the list's batches: only the edits and the delete of this item
      this.foreign = new Map(this.socket.pendingFor(this.key()).map((e) => [e.op, {
        creates: [],
        edits: (e.batch.edits ?? []).filter((x) => x.itemId === one).map(({ itemId, field, value }) => {
          const k = cellKey(itemId, field)
          return { itemId, field, value: e.locals && k in e.locals ? e.locals[k] : value }
        }),
        deletes: (e.batch.deletes ?? []).filter((x) => x === one),
        moves: [],
      }]))
      return
    }
    this.foreign = new Map(this.socket.pendingFor(this.key()).map((e) => {
      const creates = (e.batch.creates ?? []).map((wire, i) => {
        const tempId = e.tempIds[i]
        const afterId = wire.afterId == null ? null : id(wire.afterId)
        temps.add(tempId)
        this.addTempRow(tempId, { ...wire, afterId })
        return { tempId, afterId }
      })
      return [e.op, {
        creates,
        edits: (e.batch.edits ?? []).map(({ itemId, field, value }) => {
          const k = cellKey(itemId, field)
          return { itemId: id(itemId), field, value: e.locals && k in e.locals ? e.locals[k] : value }
        }),
        deletes: (e.batch.deletes ?? []).map(id),
        moves: (e.batch.moves ?? []).map((m) => ({ itemId: id(m.itemId), afterId: m.afterId === null ? null : id(m.afterId) })),
      }]
    }))
    for (const t of this.foreignTemps) if (!temps.has(t)) this.removeItem(t)
    this.foreignTemps = temps
  }

  /**
   * An outbox batch of this list was answered: its rows take their real ids as this store's own do (the echo came
   * first, so the real row is usually here already and the temp row just goes), or go with a refusal.
   */
  private foreignAnswered(op: string, createdIds: (number | null)[]): void {
    const f = this.foreign.get(op)!
    this.foreign.delete(op)
    f.creates.forEach((c, i) => {
      const real = createdIds[i]
      this.foreignTemps.delete(c.tempId)
      if (real === null || real === undefined) this.dropTemp(c.tempId, c.afterId)
      else this.mapTemp(c.tempId, real)
    })
    this.readForeign() // the socket has already moved later entries onto the real ids
    this.flush() // this store's batches that waited for those rows
  }

  // ---- server messages

  private isMine(m: ServerMsg): boolean {
    switch (m.t) {
      case 'items':
      case 'reload':
        return m.project === this.project && m.type === this.type && (m.parent ?? null) === this.parent
      case 'template':
        return m.project === this.project && m.type === this.type
      case 'comments':
      case 'attachments':
      case 'flow':
        return m.project === this.project && m.type === this.type && (this.itemId === null || m.item === this.itemId)
      case 'impact':
        return m.project === this.project && m.type === this.type && (this.itemId === null || String(this.itemId) in m.counts)
      case 'analysis':
        return m.project === this.project && m.type === this.type && (this.itemId === null || String(this.itemId) in m.marks)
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
    if (this.apply(m)) this.changed()
  }

  /** Answers to our own ops; while a load is replaying they wait their turn behind the buffered list messages. */
  private onOp(m: MsgOf<'ack'> | MsgOf<'error'>): void {
    if (this.disposed || !m.op || !(this.batches.has(m.op) || this.foreign.has(m.op))) return
    if (this.buffering) {
      this.buffer.push(m)
      return
    }
    this.apply(m)
    this.changed()
  }

  /** Applies one message; false when the snapshot stays as it was. */
  private apply(m: ServerMsg): boolean {
    switch (m.t) {
      case 'items':
        for (const it of m.items) if (this.itemId === null || it.id === this.itemId) this.upsert(it)
        for (const id of m.deleted) if (this.itemId === null || id === this.itemId) this.removeItem(id)
        break
      case 'links':
        this.applyLinks(m.added, m.removed, m.ends)
        break
      case 'template':
        this.templateVersion = m.version
        break
      case 'comments': {
        const changed = !sameCounts(this.commentCounts.get(m.item), m.counts)
        if (changed) {
          const next = new Map(this.commentCounts)
          if (Object.keys(m.counts).length) next.set(m.item, m.counts)
          else next.delete(m.item)
          this.commentCounts = next
        }
        this.commentWatchers.forEach((cb) => cb(m.item))
        return changed
      }
      case 'attachments': {
        const changed = (this.attachmentCounts.get(m.item) ?? 0) !== m.count
        if (changed) {
          const next = new Map(this.attachmentCounts)
          if (m.count > 0) next.set(m.item, m.count)
          else next.delete(m.item)
          this.attachmentCounts = next
        }
        this.attachmentWatchers.forEach((cb) => cb(m.item))
        return changed
      }
      case 'flow':
        this.flowWatchers.forEach((cb) => cb(m.item))
        return false
      case 'analysis': {
        const ids = Object.keys(m.marks).map(Number).filter((id) => this.itemId === null || id === this.itemId)
        const changed = ids.filter((id) => !sameMark(this.analysis.get(id), m.marks[id]))
        if (!changed.length) return false
        const next = new Map(this.analysis)
        for (const id of changed) {
          const mark = m.marks[id]
          if (marked(mark)) next.set(id, { unreviewed: mark.unreviewed, proposals: mark.proposals ?? {} })
          else next.delete(id)
        }
        this.analysis = next
        return true
      }
      case 'impact': {
        const ids = Object.keys(m.counts).map(Number).filter((id) => this.itemId === null || id === this.itemId)
        const changed = ids.filter((id) => (this.impactCounts.get(id) ?? 0) !== m.counts[id])
        if (changed.length) {
          const next = new Map(this.impactCounts)
          for (const id of changed) {
            if (m.counts[id] > 0) next.set(id, m.counts[id])
            else next.delete(id)
          }
          this.impactCounts = next
        }
        for (const id of ids) this.flowWatchers.forEach((cb) => cb(id))
        return changed.length > 0
      }
      case 'ack':
        if (this.foreign.has(m.op)) this.foreignAnswered(m.op, m.createdIds ?? [])
        else this.ackBatch(m)
        break
      case 'error':
        if (m.code === BUSY) this.busy(m)
        else if (m.op && this.foreign.has(m.op)) this.foreignAnswered(m.op, [])
        else this.failBatch(m)
        break
    }
    return true
  }

  private touches(l: ResolvedLink): boolean {
    return this.itemId === null ? l.from.type === this.type || l.to.type === this.type : l.from.id === this.itemId || l.to.id === this.itemId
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
      id: tempId, type: wire.type, code: '', name: null, bizId: null, systemId: null, origin: 'CURRENT', ownerId: null, ownerIds: [],
      status: null, parentId: wire.parentId ?? null, sortKey: after ? after.sortKey : END, fields: {}, version: -1,
      createdBy: 0, updatedBy: 0, updatedAt: '',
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
    if (pb.edits.length) batch.edits = pb.edits.map(({ itemId, field, value, reason }) => (reason ? { itemId, field, value, reason } : { itemId, field, value }))
    if (pb.deletes.length) batch.deletes = [...pb.deletes]
    if (pb.restores.length) batch.restores = [...pb.restores]
    if (pb.moves.length) batch.moves = pb.moves.map((m) => ({ ...m }))
    return batch
  }

  /** Sends, in order, every batch not yet sent on this connection, up to the first that waits for a real id. */
  private flush(): void {
    if (!this.live) return
    for (const pb of this.batches.values()) {
      if (pb.sentOn === this.conn) continue
      if (this.unresolved(pb)) return
      if (!this.socket.send({ t: 'batch', op: pb.op, project: this.project, batch: this.wire(pb) })) return
      pb.sentOn = this.conn
    }
  }

  private outboxEntry(pb: PendingBatch, sent: boolean): OutboxEntry {
    const entry: OutboxEntry = {
      op: pb.op, project: this.project, list: this.key(), batch: this.wire(pb), tempIds: pb.creates.map((c) => c.tempId), sent,
    }
    const locals: Record<string, unknown> = {}
    let any = false
    for (const e of pb.edits) {
      if (!('local' in e) || e.local === e.value) continue
      locals[cellKey(e.itemId, e.field)] = e.local
      any = true
    }
    if (any) entry.locals = locals
    return entry
  }

  /** Whether a pending batch of this store creates the row. */
  private pendingTemp(id: number): boolean {
    for (const b of this.batches.values()) if (b.creates.some((c) => c.tempId === id)) return true
    return false
  }

  /** A row id with an acked temp id replaced; null when it names a row that will never exist. */
  private resolveId(id: number, known: (temp: number) => boolean): number | null {
    if (id >= 0) return id
    const real = this.tempToReal.get(id)
    if (real !== undefined) return real
    return known(id) ? id : null
  }

  private resolveAnchor(id: number | null, known: (temp: number) => boolean): number | null {
    return id === null ? null : this.resolveId(id, known)
  }

  private resolveTemps(pb: PendingBatch, known: (temp: number) => boolean): void {
    const ids = (list: number[]) => list.map((id) => this.resolveId(id, known)).filter((id): id is number => id !== null)
    pb.edits = pb.edits.flatMap((e) => {
      const id = this.resolveId(e.itemId, known)
      return id === null ? [] : [{ ...e, itemId: id }]
    })
    pb.deletes = ids(pb.deletes)
    pb.restores = ids(pb.restores)
    pb.moves = pb.moves.flatMap((m) => {
      const id = this.resolveId(m.itemId, known)
      const after = m.afterId === null ? null : this.resolveId(m.afterId, known)
      return id === null || (m.afterId !== null && after === null) ? [] : [{ itemId: id, afterId: after }]
    })
  }

  private settled(op: string, rejectedCells: number, codes: readonly string[] = [], messages: readonly string[] = []): void {
    this.snap = null // the callbacks read the answered state
    this.settleListeners.forEach((cb) => cb(op, rejectedCells, codes, messages))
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
    const codes: string[] = []
    const messages: string[] = []
    for (const r of m.rejected ?? []) {
      const id = r.itemId ?? (r.createIndex === null ? null : createdIds[r.createIndex] ?? null)
      if (r.field) {
        codes.push(r.code)
        messages.push(r.message)
      }
      if (id !== null && r.field) {
        this.markRejected(cellKey(id, r.field), r)
      } else {
        if (r.itemId !== null) refusedRows.add(r.itemId)
        this.setNotice(r)
      }
    }
    for (const id of pb.deletes) if (!refusedRows.has(id)) this.removeItem(id) // normally the echo already did
    this.flush() // those that waited for these ids
    this.settled(m.op, codes.length, codes, messages)
  }

  /**
   * The server could not get the batch's lists in time (an import holds them) and did not run it: it stays, shown and
   * pending, and goes out again with the same op after a pause (a handed-over one, the socket resends). Later batches
   * were sent after it, so what they change again is left out of it: an older value must not land last.
   */
  private busy(m: MsgOf<'error'>): void {
    this.setNotice(m)
    const pb = m.op ? this.batches.get(m.op) : undefined
    if (!pb) return
    pb.sentOn = 0
    const later = [...this.batches.values()].slice([...this.batches.keys()].indexOf(pb.op) + 1)
    supersede(pb, later)
    if (isEmpty(pb)) {
      this.forget(pb.op)
      this.settled(pb.op, 0)
      return
    }
    if (this.busyTimer === null) {
      this.busyTimer = setTimeout(() => {
        this.busyTimer = null
        this.flush()
      }, BUSY_RETRY_MS)
    }
  }

  /** An `error` answering an op is final: the server's op dedup would give the same error again. */
  private failBatch(m: MsgOf<'error'>): void {
    const pb = m.op ? this.batches.get(m.op) : undefined
    if (!pb) return
    this.forget(pb.op)
    for (const c of pb.creates) this.dropTemp(c.tempId, c.wire.afterId ?? null)
    for (const e of pb.edits) if (e.itemId >= 0) this.markRejected(cellKey(e.itemId, e.field), m)
    this.setNotice(m)
    this.flush()
    this.settled(pb.op, pb.edits.length, pb.edits.map(() => m.code), pb.edits.map(() => m.message))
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
    this.tempListeners.forEach((cb) => cb(temp, real))
  }

  /**
   * The create was refused: the row goes, and so do edits still waiting for it. Creates placed after it take its own
   * anchor instead, so their rows are not lost.
   */
  private dropTemp(temp: number, anchor: number | null): void {
    this.droppedTemps.add(temp)
    this.removeItem(temp)
    for (const [op, b] of [...this.batches]) {
      b.edits = b.edits.filter((e) => e.itemId !== temp)
      b.deletes = b.deletes.filter((id) => id !== temp)
      b.restores = b.restores.filter((id) => id !== temp)
      b.moves = b.moves.filter((mv) => mv.itemId !== temp && mv.afterId !== temp)
      for (const c of b.creates) if (c.wire.afterId === temp) c.wire.afterId = anchor
      if (isEmpty(b)) this.forget(op)
    }
    this.tempListeners.forEach((cb) => cb(temp, null))
  }

  /** Links written: the socket's `links` message, or a link-cells answer (the same links, applied by id). */
  private applyLinks(added: LinkView[], removed: number[], ends: ItemLabel[]): void {
    for (const l of resolveLinks(added, ends)) if (this.touches(l)) this.links.set(l.id, l)
    for (const id of removed) this.links.delete(id)
    this.linksDirty = true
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

/** One item's open counts alike (no entry: none). */
function sameCounts(a: Readonly<Record<string, number>> | undefined, b: Readonly<Record<string, number>>): boolean {
  const keys = Object.keys(b)
  if (!a) return keys.length === 0
  return Object.keys(a).length === keys.length && keys.every((k) => a[k] === b[k])
}

function isEmpty(b: PendingBatch): boolean {
  return !b.creates.length && !b.edits.length && !b.deletes.length && !b.restores.length && !b.moves.length
}

/**
 * Shows pending moves in the order: each item goes right after its anchor, or (no anchor) before its first sibling;
 * one whose anchor is not shown stays where it is. Display only: the server's sort keys arrive with the echo.
 */
function showMoves(items: ItemDto[], moves: Move[]): void {
  for (const m of moves) {
    const from = items.findIndex((i) => i.id === m.itemId)
    if (from < 0) continue
    const [it] = items.splice(from, 1)
    let at: number
    if (m.afterId === null) {
      at = items.findIndex((i) => i.parentId === it.parentId)
    } else {
      at = items.findIndex((i) => i.id === m.afterId)
      if (at >= 0) at++
    }
    items.splice(at < 0 ? from : at, 0, it)
  }
}

/** The payload's marks as the snapshot keeps them: by item id, an entry for each item not reviewed or with a proposal. */
export function analysisMarks(a: ListPayload['analysis']): ReadonlyMap<number, AnalysisMark> {
  const out = new Map<number, AnalysisMark>()
  if (!a) return out
  for (const id of a.unreviewed) out.set(id, { unreviewed: true, proposals: {} })
  for (const [id, proposals] of Object.entries(a.proposals)) {
    const n = Number(id)
    out.set(n, { unreviewed: out.get(n)?.unreviewed ?? false, proposals })
  }
  return out
}

const marked = (m: AnalysisMark) => m.unreviewed || Object.keys(m.proposals ?? {}).length > 0

/** Whether a message's mark is the one kept (no entry: nothing marked). */
function sameMark(kept: AnalysisMark | undefined, m: AnalysisMark): boolean {
  if (!kept) return !marked(m)
  return kept.unreviewed === m.unreviewed && JSON.stringify(kept.proposals) === JSON.stringify(m.proposals ?? {})
}
