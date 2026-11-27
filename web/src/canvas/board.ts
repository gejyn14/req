import { api, ApiError } from '../api/http'
import type { DiagramNode } from '../api/types'
import type { ClientMsg, DragNode, MsgOf, ServerMsg, SocketState } from '../sync/SyncSocket'

/** Where a box sits, as this client shows it. */
export interface Placement {
  itemId: number
  x: number
  y: number
  hidden: boolean
}

/** A box someone else is dragging: where it is now, and who. `ended`: they let go and their stored place is on its way. */
export interface RemoteDrag {
  x: number
  y: number
  by: number
  name: string
  color: string
  at: number
  ended: boolean
}

export interface BoardSnapshot {
  /** Every node: this client's unanswered writes over the stored nodes, hidden ones too. */
  nodes: ReadonlyMap<number, Placement>
  /** Boxes others are dragging right now. */
  remote: ReadonlyMap<number, RemoteDrag>
}

/** What a board needs from the socket; SyncSocket has it. */
export interface BoardSocket {
  readonly state: SocketState
  send(msg: ClientMsg): boolean
  on<T extends ServerMsg['t']>(t: T, h: (m: MsgOf<T>) => void): () => void
}

export interface BoardApi {
  put<T>(path: string, body: unknown): Promise<T>
}

export interface BoardOptions {
  /** Null for a 업무 view nobody has stored: nothing to follow, and nothing may be placed until its row is stored. */
  id: number | null
  socket: BoardSocket
  api?: BoardApi
  /** A write the server refused: its message. The boxes go back to where the server has them. */
  onError?: (message: string) => void
  now?: () => number
}

/** A drag not heard from for this long is over (the mover's socket went away). */
export const DRAG_SILENT_MS = 5000
/** After a drag ends, its last place shows this long at most while the stored place is on its way. */
export const DRAG_SETTLE_MS = 3000

/**
 * The shared places of one diagram's boxes (a board), knowing nothing of what the boxes show. Stored nodes carry the
 * diagram's version at their last write, and a copy replaces another only when newer, so pushes and answers can arrive in
 * any order. This client's writes show at once and go out one PUT at a time, later ones merged while one is out. Others'
 * drags arrive over the socket and show over the stored place until the mover lets go and the stored place arrives.
 *
 * <p>The owner opens the board on each connection ({@link resubscribe}, before its own barrier) and loads the nodes it
 * reads ({@link load}). Compatible with useSyncExternalStore; free of React.
 */
export class Board {
  readonly id: number | null
  private readonly socket: BoardSocket
  private readonly http: BoardApi
  private readonly onError: (message: string) => void
  private readonly now: () => number
  private stored = new Map<number, DiagramNode>()
  private pending = new Map<number, Placement>()
  private queued = new Map<number, Placement>()
  private sending = false
  private idle: (() => void)[] = []
  private remote = new Map<number, RemoteDrag>()
  private snap: BoardSnapshot | null = null
  private readonly listeners = new Set<() => void>()
  private readonly offs: (() => void)[]
  private sweeper: ReturnType<typeof setInterval> | null = null
  private disposed = false

  constructor(o: BoardOptions) {
    this.id = o.id
    this.socket = o.socket
    this.http = o.api ?? api
    this.onError = o.onError ?? (() => {})
    this.now = o.now ?? Date.now
    this.offs = [
      o.socket.on('diagram', (m) => this.onStored(m)),
      o.socket.on('drag', (m) => this.onDrag(m)),
    ]
  }

  /** Sends `dsub`; false while the socket is not open. */
  resubscribe(): boolean {
    return this.id === null || this.socket.send({ t: 'dsub', diagram: this.id })
  }

  /** Nodes read over REST, merged by version with what the socket brought meanwhile. */
  load(nodes: readonly DiagramNode[]): void {
    if (this.mergeStored(nodes)) this.changed()
  }

  getSnapshot = (): BoardSnapshot => {
    if (this.snap) return this.snap
    const nodes = new Map<number, Placement>()
    for (const n of this.stored.values()) nodes.set(n.itemId, { itemId: n.itemId, x: n.x, y: n.y, hidden: n.hidden })
    for (const p of this.pending.values()) nodes.set(p.itemId, p)
    this.snap = { nodes, remote: new Map(this.remote) }
    return this.snap
  }

  subscribe = (cb: () => void): (() => void) => {
    this.listeners.add(cb)
    return () => void this.listeners.delete(cb)
  }

  /** Sets where boxes sit (or that they are off the diagram): shown now, stored in order. */
  place(placements: readonly Placement[]): void {
    if (this.id === null) throw new Error('a diagram is stored before anything is placed in it')
    if (this.disposed || placements.length === 0) return
    for (const p of placements) {
      const copy = { ...p }
      this.pending.set(p.itemId, copy)
      this.queued.set(p.itemId, copy)
    }
    this.changed()
    void this.flush()
  }

  /** Resolves once this client's writes so far are answered (or the board is closed). */
  settled(): Promise<void> {
    if (this.disposed || (!this.sending && this.queued.size === 0)) return Promise.resolve()
    return new Promise((done) => this.idle.push(done))
  }

  /** Tells the others where the boxes being dragged are; `end` when the drag ends there. */
  drag(nodes: readonly { itemId: number; x: number; y: number }[], end: boolean): void {
    if (this.disposed || nodes.length === 0) return
    if (this.id !== null) this.socket.send({ t: 'drag', diagram: this.id, nodes: nodes.map((n): DragNode => ({ item: n.itemId, x: n.x, y: n.y })), end })
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.offs.forEach((off) => off())
    if (this.sweeper) clearInterval(this.sweeper)
    if (this.id !== null) this.socket.send({ t: 'dunsub', diagram: this.id })
    this.listeners.clear()
    this.wake()
  }

  private async flush(): Promise<void> {
    if (this.sending || this.queued.size === 0) return
    this.sending = true
    const batch = [...this.queued.values()]
    this.queued = new Map()
    try {
      const r = await this.http.put<{ nodes: DiagramNode[] }>(`/api/diagrams/${this.id}/nodes`, { nodes: batch })
      if (!this.disposed) this.mergeStored(r.nodes)
    } catch (e) {
      if (!this.disposed) this.onError(e instanceof ApiError ? e.message : '위치를 저장하지 못했습니다. 잠시 뒤 다시 해 보세요.')
    } finally {
      this.sending = false
      for (const p of batch) if (this.pending.get(p.itemId) === p) this.pending.delete(p.itemId)
      if (!this.disposed) {
        this.changed()
        void this.flush()
      }
      if (!this.sending) this.wake()
    }
  }

  private wake(): void {
    const waiting = this.idle
    this.idle = []
    waiting.forEach((done) => done())
  }

  private onStored(m: MsgOf<'diagram'>): void {
    if (this.disposed || m.diagram !== this.id) return
    let changed = this.mergeStored(m.nodes)
    for (const n of m.nodes) {
      const d = this.remote.get(n.itemId)
      if (d && (d.ended || d.by === m.by)) changed = this.remote.delete(n.itemId) || changed
    }
    if (changed) this.changed()
  }

  private onDrag(m: MsgOf<'drag'>): void {
    if (this.disposed || m.diagram !== this.id) return
    const at = this.now()
    for (const n of m.nodes) this.remote.set(n.item, { x: n.x, y: n.y, by: m.by, name: m.name, color: m.color, at, ended: m.end })
    this.sweeper ??= setInterval(() => this.sweep(), 1000)
    this.changed()
  }

  private sweep(): void {
    const at = this.now()
    let changed = false
    for (const [id, d] of this.remote) {
      if (at - d.at > (d.ended ? DRAG_SETTLE_MS : DRAG_SILENT_MS)) changed = this.remote.delete(id) || changed
    }
    if (this.remote.size === 0 && this.sweeper) {
      clearInterval(this.sweeper)
      this.sweeper = null
    }
    if (changed) this.changed()
  }

  private mergeStored(nodes: readonly DiagramNode[]): boolean {
    let changed = false
    for (const n of nodes) {
      const cur = this.stored.get(n.itemId)
      if (cur && cur.version >= n.version) continue
      this.stored.set(n.itemId, n)
      changed = true
    }
    return changed
  }

  private changed(): void {
    this.snap = null
    this.listeners.forEach((l) => l())
  }
}
