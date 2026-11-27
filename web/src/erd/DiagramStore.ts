import { ApiError } from '../api/http'
import { resolveLinks, type ResolvedLink } from '../api/links'
import type { ItemDto, ItemLabel } from '../api/types'
import { Board, type BoardSnapshot } from '../canvas/board'
import type { ClientMsg, ListKeyMsg, MsgOf, ServerMsg, SocketState } from '../sync/SyncSocket'
import { bizPayloadPath, type Diagram, type DiagramPayload } from './api'

/** What a diagram store needs from the socket; SyncSocket has it. */
export interface DiagramSocket {
  readonly state: SocketState
  send(msg: ClientMsg): boolean
  on<T extends ServerMsg['t']>(t: T, h: (m: MsgOf<T>) => void): () => void
  onState(h: (s: SocketState) => void): () => void
  barrier(): Promise<void>
}

export interface DiagramApi {
  get<T>(path: string): Promise<T>
  put<T>(path: string, body: unknown): Promise<T>
}

export interface DiagramStoreOptions {
  project: number
  /** ENTITY or TABLE, and its child type. */
  type: string
  childType: string
  /** The other ERD's type: the names its MAPS ends show come from its list. */
  otherType: string
  /** Null for a 업무 view nobody has stored: read by its 업무 until someone stores its row. */
  diagramId: number | null
  bizId?: number | null
  socket: DiagramSocket
  api: DiagramApi
  onError?: (message: string) => void
}

export interface DiagramSnapshot {
  diagram: Diagram | null
  /** The items it shows, in list order: hidden ones left out. */
  items: ItemDto[]
  byId: ReadonlyMap<number, ItemDto>
  /** Each shown item's live 속성 or 컬럼, in list order. */
  children: ReadonlyMap<number, ItemDto[]>
  /** ERD_REL and MAPS links touching the items. */
  links: ResolvedLink[]
  board: BoardSnapshot
  loaded: boolean
  /** Subscribed and loaded on the current connection: others' changes arrive live. */
  live: boolean
  error: string | null
  /** Someone deleted this (named) diagram. */
  deleted: boolean
  /** How many times the whole diagram has been read: what a later read brings shows in a higher count. */
  reads: number
}

const LINK_TYPES = new Set(['ERD_REL', 'MAPS'])
const REFETCH_WAIT_MS = 150
const NO_CHILDREN: ItemDto[] = []

const byListOrder = (a: ItemDto, b: ItemDto) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : a.id - b.id)

/**
 * One open diagram: the items it shows, their 속성 or 컬럼 and their links, kept live from the 엔터티 (or 테이블) list's
 * own messages, and its {@link Board} for where the boxes sit. It writes nothing itself: boxes and links are made through
 * the lists' paths, places through the board.
 *
 * <p>Loading, and again on every reconnect: `sub` to the type's list, its child list and the other ERD's list, `dsub`, a
 * ping barrier, the REST GET, then the list messages that arrived meanwhile replayed on top. A 업무 view takes in an item
 * of its 업무 that appears or moves in; a named diagram takes in only what is placed in it (a stored node for an item it
 * does not hold reads the diagram again). A 업무 view nobody has stored is read by its 업무 and follows nothing by id;
 * once its row is stored ({@link DiagramSnapshot.diagram} gets an id) its owner opens it by id instead.
 * Compatible with useSyncExternalStore; free of React.
 */
export class DiagramStore {
  readonly board: Board
  private readonly o: DiagramStoreOptions
  private diagram: Diagram | null = null
  private items = new Map<number, ItemDto>()
  private children = new Map<number, Map<number, ItemDto>>()
  private parentOf = new Map<number, number>()
  /** Each item's rows in list order, kept until they change, so an unchanged box keeps the same array. */
  private sorted = new Map<number, ItemDto[]>()
  private links = new Map<number, ResolvedLink>()
  private loaded = false
  private live = false
  private error: string | null = null
  private deleted = false
  private reads = 0
  private buffering = false
  private buffer: ServerMsg[] = []
  /**
   * Set when a message changed what the diagram shows; only then is there a new snapshot. The lists bring the other
   * 업무's rows too, several a second on a busy day (R1), and each new snapshot draws all 500 boxes and 450 lines again.
   */
  private touched = false
  private gen = 0
  private refetchTimer: ReturnType<typeof setTimeout> | null = null
  private started = false
  private disposed = false
  private snap: DiagramSnapshot | null = null
  private boardSnap: BoardSnapshot
  private readonly listeners = new Set<() => void>()
  private readonly offs: (() => void)[]

  constructor(o: DiagramStoreOptions) {
    this.o = o
    this.board = new Board({ id: o.diagramId, socket: o.socket, api: o.api, onError: o.onError })
    this.boardSnap = this.board.getSnapshot()
    const list = (m: ServerMsg) => this.onList(m)
    this.offs = [
      o.socket.on('items', list),
      o.socket.on('reload', list),
      o.socket.on('links', list),
      o.socket.on('diagram', list),
      o.socket.on('diagrams', list),
      o.socket.onState((s) => this.onState(s)),
      this.board.subscribe(() => {
        this.boardSnap = this.board.getSnapshot()
        this.changed()
      }),
    ]
  }

  /** Resolves once loaded: over the socket when it is open, over REST alone when it is not. */
  load(): Promise<void> {
    if (this.started) return Promise.resolve()
    this.started = true
    return this.o.socket.state === 'open' ? this.resync() : this.fetch(++this.gen).then(() => {})
  }

  getSnapshot = (): DiagramSnapshot => {
    if (this.snap) return this.snap
    const nodes = this.boardSnap.nodes
    const items = [...this.items.values()].filter((i) => !nodes.get(i.id)?.hidden).sort(byListOrder)
    const byId = new Map(items.map((i) => [i.id, i]))
    const children = new Map<number, ItemDto[]>()
    for (const i of items) {
      let rows = this.sorted.get(i.id)
      if (!rows) {
        const c = this.children.get(i.id)
        rows = c && c.size ? [...c.values()].sort(byListOrder) : NO_CHILDREN
        this.sorted.set(i.id, rows)
      }
      children.set(i.id, rows)
    }
    this.snap = {
      diagram: this.diagram, items, byId, children, links: [...this.links.values()].sort((a, b) => a.id - b.id), board: this.boardSnap,
      loaded: this.loaded, live: this.live, error: this.error, deleted: this.deleted, reads: this.reads,
    }
    return this.snap
  }

  subscribe = (cb: () => void): (() => void) => {
    this.listeners.add(cb)
    return () => void this.listeners.delete(cb)
  }

  /** An item this client just made on the diagram, shown before its list message arrives. */
  addLocal(item: ItemDto): void {
    const cur = this.items.get(item.id)
    if (this.disposed || (cur && cur.version >= item.version)) return
    this.items.set(item.id, item)
    this.changed()
  }

  /**
   * Items this client put on the diagram, shown now; their 속성 or 컬럼 and 관계 are read with the diagram once their
   * places are stored, as no list message brings rows nobody changed.
   */
  include(items: readonly ItemDto[]): void {
    items.forEach((i) => this.addLocal(i))
    void this.board.settled().then(() => this.refetch())
  }

  /** Reads the whole diagram again (a 업무 change brought in an item whose rows this store has not seen). */
  refetch(): void {
    if (this.disposed || this.refetchTimer) return
    this.refetchTimer = setTimeout(() => {
      this.refetchTimer = null
      if (this.disposed) return
      if (this.live) void this.resync()
      else void this.fetch(++this.gen)
    }, REFETCH_WAIT_MS)
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.offs.forEach((off) => off())
    if (this.refetchTimer) clearTimeout(this.refetchTimer)
    if (this.o.socket.state === 'open') {
      for (const k of this.keys()) this.o.socket.send({ t: 'unsub', ...k })
    }
    this.board.dispose()
    this.listeners.clear()
  }

  // ---- loading

  private keys(): ListKeyMsg[] {
    return [this.o.type, this.o.childType, this.o.otherType].map((type) => ({ project: this.o.project, type, parent: null }))
  }

  private onState(s: SocketState): void {
    if (this.disposed) return
    if (s === 'open') {
      if (this.started) void this.resync()
    } else if (this.live) {
      this.live = false
      this.changed()
    }
  }

  private async resync(): Promise<void> {
    const gen = ++this.gen
    this.live = false
    this.buffering = true
    this.buffer = []
    const s = this.o.socket
    let subscribed = this.keys().every((k) => s.send({ t: 'sub', ...k })) && this.board.resubscribe()
    if (subscribed) {
      try {
        await s.barrier()
      } catch {
        subscribed = false
      }
    }
    if (gen !== this.gen || this.disposed) return
    if (!subscribed) {
      this.buffering = false
      if (!this.loaded) await this.fetch(gen)
      return
    }
    if (!(await this.fetch(gen))) return
    const msgs = this.buffer
    this.buffer = []
    this.buffering = false
    let again = false
    for (const m of msgs) again = this.apply(m) || again
    this.live = true
    this.changed()
    if (again) this.refetch()
  }

  /** False when a newer load took over. */
  private async fetch(gen: number): Promise<boolean> {
    let p: DiagramPayload
    try {
      const { diagramId, project, type, bizId } = this.o
      p = await this.o.api.get<DiagramPayload>(diagramId !== null ? `/api/diagrams/${diagramId}` : bizPayloadPath(project, type, bizId!))
    } catch (e) {
      if (gen !== this.gen || this.disposed) return false
      this.error = e instanceof ApiError ? e.message : '다이어그램을 불러오지 못했습니다. 새로 고쳐 보세요.'
      if (e instanceof ApiError && e.status === 404) this.deleted = true
      this.buffering = false
      this.loaded = true
      this.changed()
      return false
    }
    if (gen !== this.gen || this.disposed) return false
    this.diagram = p.diagram
    this.items = new Map(p.items.map((i) => [i.id, i]))
    this.children = new Map()
    this.parentOf = new Map()
    this.sorted = new Map()
    for (const c of p.children) this.putChild(c)
    this.links = new Map(resolveLinks(p.links, p.ends).map((l) => [l.id, l]))
    this.board.load(p.nodes)
    this.loaded = true
    this.reads++
    this.error = null
    this.changed()
    return true
  }

  // ---- messages

  private mine(m: ServerMsg): boolean {
    switch (m.t) {
      case 'items':
      case 'reload':
        return m.project === this.o.project && m.parent === null && [this.o.type, this.o.childType, this.o.otherType].includes(m.type)
      case 'links':
        return true
      case 'diagram':
        return m.diagram === this.o.diagramId
      case 'diagrams':
        return m.project === this.o.project && m.type === this.o.type
      default:
        return false
    }
  }

  private onList(m: ServerMsg): void {
    if (this.disposed || !this.mine(m)) return
    if (this.buffering) {
      this.buffer.push(m)
      return
    }
    this.touched = false
    if (this.apply(m)) this.refetch()
    if (this.touched) this.changed()
  }

  /** Applies one message; true when only reading the diagram again can bring it in whole. */
  private apply(m: ServerMsg): boolean {
    switch (m.t) {
      case 'reload':
        return true
      case 'items':
        if (m.type === this.o.otherType) return this.relabel(m.items)
        return m.type === this.o.type ? this.applyItems(m) : this.applyChildren(m)
      case 'links':
        for (const l of resolveLinks(m.added, m.ends)) {
          if (LINK_TYPES.has(l.type) && (this.items.has(l.from.id) || this.items.has(l.to.id))) {
            this.links.set(l.id, l)
            this.touched = true
          }
        }
        for (const id of m.removed) if (this.links.delete(id)) this.touched = true
        return false
      case 'diagram':
        if (m.deleted) this.deleted = true
        if (m.name !== undefined && this.diagram) this.diagram = { ...this.diagram, name: m.name }
        this.touched ||= m.deleted === true || m.name !== undefined
        return m.nodes.some((n) => !n.hidden && !this.items.has(n.itemId))
      case 'diagrams': {
        const d = m.diagram
        if (this.o.diagramId === null && !m.deleted && d.id !== null && d.name === null && d.bizId === this.o.bizId) {
          this.diagram = d
          this.touched = true
        }
        return false
      }
      default:
        return false
    }
  }

  /** The other ERD's items as their list now names them, on the ends of the MAPS links that show them. */
  private relabel(changed: readonly ItemDto[]): boolean {
    const byId = new Map(changed.map((i) => [i.id, i]))
    const named = (end: ItemLabel) => {
      const i = byId.get(end.id)
      return i && (i.code !== end.code || i.name !== end.name) ? { ...end, code: i.code, name: i.name } : end
    }
    for (const [id, l] of this.links) {
      const from = named(l.from)
      const to = named(l.to)
      if (from !== l.from || to !== l.to) {
        this.links.set(id, { ...l, from, to })
        this.touched = true
      }
    }
    return false
  }

  private applyItems(m: MsgOf<'items'>): boolean {
    const d = this.diagram
    const byBiz = d !== null && d.name === null
    let unseen = false
    for (const it of m.items) {
      const cur = this.items.get(it.id)
      if (cur && it.version < cur.version) continue
      // A named diagram holds what is placed in it: a restored item comes back to the place it had.
      const belongs = byBiz ? it.bizId === d.bizId : !!cur || this.boardSnap.nodes.get(it.id)?.hidden === false
      if (belongs) {
        this.items.set(it.id, it)
        this.touched = true
        if (!cur && it.version > 1) unseen = true // an older item came in: its 속성 are not here
      } else if (cur) {
        this.dropItem(it.id)
      }
    }
    for (const id of m.deleted) this.dropItem(id)
    return unseen
  }

  private applyChildren(m: MsgOf<'items'>): boolean {
    for (const c of m.items) {
      const was = this.parentOf.get(c.id)
      const cur = was === undefined ? undefined : this.children.get(was)?.get(c.id)
      if (cur && c.version < cur.version) continue
      if (was !== undefined) this.dropChild(c.id)
      if (c.parentId !== null && this.items.has(c.parentId)) this.putChild(c)
    }
    for (const id of m.deleted) this.dropChild(id)
    return false
  }

  private putChild(c: ItemDto): void {
    if (c.parentId === null) return
    let rows = this.children.get(c.parentId)
    if (!rows) this.children.set(c.parentId, (rows = new Map()))
    rows.set(c.id, c)
    this.parentOf.set(c.id, c.parentId)
    this.sorted.delete(c.parentId)
    this.touched = true
  }

  private dropChild(id: number): void {
    const parent = this.parentOf.get(id)
    if (parent === undefined) return
    this.parentOf.delete(id)
    this.children.get(parent)?.delete(id)
    this.sorted.delete(parent)
    this.touched = true
  }

  private dropItem(id: number): void {
    if (this.items.delete(id)) this.touched = true
    const rows = this.children.get(id)
    if (rows) for (const c of rows.keys()) this.parentOf.delete(c)
    this.children.delete(id)
    this.sorted.delete(id)
  }

  private changed(): void {
    this.snap = null
    this.listeners.forEach((l) => l())
  }
}
