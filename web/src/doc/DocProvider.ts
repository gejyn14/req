import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate, removeAwarenessStates } from 'y-protocols/awareness'
import * as Y from 'yjs'
import type { MarkdownOut } from '../richtext/markdown'
import { IDLE_COMMIT_MS } from '../richtext/value'
import { encode, MAX_MENTIONS, readFrame, type ServerMessage, withSaneCarets } from './protocol'
import { readableCopy } from './readable'

/** What a document's socket needs of a WebSocket; the tests give an in-memory one. */
export interface DocSocketLike {
  binaryType: string
  send(data: Uint8Array): void
  close(code?: number, reason?: string): void
  onopen: (() => void) | null
  onmessage: ((e: { data: ArrayBuffer | Uint8Array }) => void) | null
  onclose: ((e: { code: number }) => void) | null
  onerror: (() => void) | null
}

/**
 * connecting: before the first SYNCED. syncing: open again, the stored state on its way. live: in step with the server.
 * offline: the socket is gone and another is tried; edits wait. gone: no such document (4404). ended: signed out (4401).
 */
export type DocStatus = 'connecting' | 'syncing' | 'live' | 'offline' | 'gone' | 'ended'

export interface DocSnapshot {
  status: DocStatus
  /** May change the document, as the server last said. */
  canWrite: boolean
  /** Changes sent or waiting that the server has not stored yet. */
  unsaved: number
  /** Just came back after being offline (for a few seconds). */
  reconnected: boolean
}

export interface DocProviderOptions {
  url: string
  doc: Y.Doc
  connect?: (url: string) => DocSocketLike
  /** How the readable copy writes its markdown: chips as they read now, IO views as the page shows their rows. */
  markdown: () => MarkdownOut
  /** The server refused a change: the document must be opened again from what is stored. */
  onDenied?: (reason: string) => void
  /** Waits between tries to reconnect; the last repeats. */
  backoffMs?: number[]
  awarenessMs?: number
  reconnectedMs?: number
  /**
   * A writer's pause after its last change before it sends the readable copy unasked, once the server has stored the
   * change: a window shut without a pagehide (a crash, a killed browser) then loses only what was typed in that pause.
   */
  readableMs?: number
}

/** The socket of an item's document (req.doc.DocSocket). */
export const docUrl = (itemId: number) => `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws/doc/${itemId}`

const BACKOFF = [500, 1000, 2000, 4000, 10_000]

/**
 * Keeps a Y.Doc in step with /ws/doc/{itemId} (req.doc.DocRooms). On open the server sends the stored state, its state
 * vector and SYNCED; until then what comes is held and applied in one transaction. Then a writer sends what the server
 * lacks (changes made offline, or sent and never answered), and from then on each change as it happens. Awareness goes
 * out at most every `awarenessMs`. A closed socket is opened again after a wait that grows; local edits stay in the
 * doc meanwhile and go out with the next sync. Whatever page holds it, a writer answers the server's requests for the
 * whole state and for the readable copy from the Y.Doc alone, so the server may ask any writer.
 */
export class DocProvider {
  readonly doc: Y.Doc
  readonly awareness: Awareness
  private readonly o: DocProviderOptions
  private socket: DocSocketLike | null = null
  private snap: DocSnapshot = { status: 'connecting', canWrite: false, unsaved: 0, reconnected: false }
  private readonly listeners = new Set<() => void>()
  private held: Uint8Array[] = []
  private serverVector: Uint8Array | null = null
  private inflight = 0
  private offlineEdits = false
  /** Every stored update up to this one is in the doc. */
  private knownSeq = 0
  private editedSinceReadable = false
  private wasLive = false
  private tries = 0
  private retry: ReturnType<typeof setTimeout> | null = null
  private awarenessTimer: ReturnType<typeof setTimeout> | null = null
  private reconnectedTimer: ReturnType<typeof setTimeout> | null = null
  private readableTimer: ReturnType<typeof setTimeout> | null = null
  private readonly changedClients = new Set<number>()
  /** People whose @chips this writer put in, not yet told to the server. */
  private readonly claims = new Set<number>()
  private destroyed = false

  constructor(o: DocProviderOptions) {
    this.o = o
    this.doc = o.doc
    this.awareness = new Awareness(o.doc)
    this.doc.on('update', this.onDocUpdate)
    this.awareness.on('update', this.onAwarenessUpdate)
    this.open()
  }

  subscribe = (cb: () => void) => {
    this.listeners.add(cb)
    return () => {
      this.listeners.delete(cb)
    }
  }

  getSnapshot = () => this.snap

  private set(patch: Partial<DocSnapshot>) {
    const next = { ...this.snap, ...patch }
    if (next.status === this.snap.status && next.canWrite === this.snap.canWrite && next.unsaved === this.snap.unsaved
      && next.reconnected === this.snap.reconnected) return
    this.snap = next
    this.listeners.forEach((l) => l())
  }

  private unsavedNow() {
    return this.inflight + (this.offlineEdits ? 1 : 0)
  }

  private open() {
    if (this.destroyed) return
    const s = (this.o.connect ?? ((url) => new WebSocket(url) as unknown as DocSocketLike))(this.o.url)
    s.binaryType = 'arraybuffer'
    this.socket = s
    this.held = []
    this.serverVector = null
    s.onopen = () => {
      if (this.wasLive) this.set({ status: 'syncing' })
    }
    s.onmessage = (e) => {
      if (this.socket !== s) return
      const bytes = e.data instanceof Uint8Array ? e.data : new Uint8Array(e.data)
      let messages: ServerMessage[]
      try {
        messages = readFrame(bytes)
      } catch {
        s.close(1007)
        return
      }
      for (const m of messages) this.receive(m)
    }
    s.onclose = (e) => {
      if (this.socket !== s) return
      this.socket = null
      this.closed(e.code)
    }
    s.onerror = () => {}
  }

  private send(m: Uint8Array) {
    this.socket?.send(m)
  }

  private receive(m: ServerMessage) {
    const live = this.snap.status === 'live'
    switch (m.t) {
      case 'update':
        if (live) Y.applyUpdate(this.doc, m.update, this)
        else this.held.push(m.update)
        break
      case 'step1':
        this.serverVector = m.stateVector
        break
      case 'awareness':
        applyAwarenessUpdate(this.awareness, withSaneCarets(m.update), this)
        break
      case 'synced':
        this.synced(m.head, m.canWrite)
        break
      case 'ack':
        this.inflight = Math.max(0, this.inflight - 1)
        this.knownSeq = Math.max(this.knownSeq, m.seq)
        this.set({ unsaved: this.unsavedNow() })
        break
      case 'compactRequest':
        if (live && this.snap.canWrite) this.send(encode.compact(m.seq, Y.encodeStateAsUpdate(this.doc), Y.encodeStateVector(this.doc)))
        break
      case 'readableRequest':
        this.knownSeq = Math.max(this.knownSeq, m.seq)
        if (live && this.snap.canWrite) this.sendReadable()
        break
      case 'denied':
        this.set({ canWrite: false })
        this.o.onDenied?.(m.reason)
        break
      case 'compacted':
        break
    }
  }

  private synced(head: number, canWrite: boolean) {
    const held = this.held
    this.held = []
    if (held.length) {
      Y.transact(this.doc, () => {
        for (const u of held) Y.applyUpdate(this.doc, u, this)
      }, this)
    }
    this.knownSeq = Math.max(this.knownSeq, head)
    const back = this.wasLive
    this.wasLive = true
    this.tries = 0
    this.inflight = 0
    if (canWrite && this.serverVector && (this.offlineEdits || ahead(Y.encodeStateVector(this.doc), this.serverVector))) {
      this.sendClaims()
      this.send(encode.update(Y.encodeStateAsUpdate(this.doc, this.serverVector)))
      this.inflight = 1
    }
    this.offlineEdits = false
    this.set({ status: 'live', canWrite, unsaved: this.unsavedNow(), reconnected: back })
    if (back) {
      if (this.reconnectedTimer) clearTimeout(this.reconnectedTimer)
      this.reconnectedTimer = setTimeout(() => this.set({ reconnected: false }), this.o.reconnectedMs ?? 3000)
    }
    if (this.awareness.getLocalState() !== null) this.send(encode.awareness(encodeAwarenessUpdate(this.awareness, [this.doc.clientID])))
  }

  private closed(code: number) {
    if (this.inflight > 0) this.offlineEdits = true
    this.inflight = 0
    const others = [...this.awareness.getStates().keys()].filter((c) => c !== this.doc.clientID)
    if (others.length) removeAwarenessStates(this.awareness, others, this)
    if (this.destroyed) return
    if (code === 4404) {
      this.set({ status: 'gone', unsaved: this.unsavedNow() })
      return
    }
    if (code === 4401 || code === 1008) {
      this.set({ status: 'ended', unsaved: this.unsavedNow() })
      return
    }
    this.set({ status: this.wasLive ? 'offline' : 'connecting', unsaved: this.unsavedNow(), reconnected: false })
    const backoff = this.o.backoffMs ?? BACKOFF
    const wait = backoff[Math.min(this.tries, backoff.length - 1)]
    this.tries++
    this.retry = setTimeout(() => {
      this.retry = null
      this.open()
    }, wait)
  }

  private onDocUpdate = (update: Uint8Array, origin: unknown) => {
    if (origin === this) return
    this.editedSinceReadable = true
    if (this.snap.status === 'live' && this.snap.canWrite) {
      this.sendClaims()
      this.send(encode.update(update))
      this.inflight++
      this.readableSoon()
    } else {
      this.offlineEdits = true
    }
    this.set({ unsaved: this.unsavedNow() })
  }

  private onAwarenessUpdate = ({ added, updated, removed }: { added: number[]; updated: number[]; removed: number[] }, origin: unknown) => {
    if (origin !== 'local') return
    for (const c of [...added, ...updated, ...removed]) this.changedClients.add(c)
    if (this.awarenessTimer) return
    this.awarenessTimer = setTimeout(() => {
      this.awarenessTimer = null
      const clients = [...this.changedClients]
      this.changedClients.clear()
      if (this.snap.status === 'live' && clients.length) this.send(encode.awareness(encodeAwarenessUpdate(this.awareness, clients)))
    }, this.o.awarenessMs ?? 50)
  }

  private readableSoon() {
    if (this.readableTimer) clearTimeout(this.readableTimer)
    this.readableTimer = setTimeout(() => {
      this.readableTimer = null
      if (this.destroyed || this.snap.status !== 'live' || !this.snap.canWrite || !this.editedSinceReadable) return
      // its seq is the last the server stored: wait until it has stored this writer's changes
      if (this.inflight > 0) return this.readableSoon()
      this.sendReadable()
    }, this.o.readableMs ?? IDLE_COMMIT_MS)
  }

  private sendReadable() {
    this.editedSinceReadable = false
    this.send(encode.readable(this.knownSeq, JSON.stringify(readableCopy(this.doc, this.o.markdown()))))
  }

  /**
   * This writer put @chips of these people into the document (the editor's own change, never one that came in): the
   * server credits them to this writer once the update holding them is stored, which the next update sent is.
   */
  claim(users: number[]) {
    for (const u of users) if (Number.isSafeInteger(u) && u > 0 && this.claims.size < MAX_MENTIONS) this.claims.add(u)
  }

  private sendClaims() {
    if (!this.claims.size) return
    this.send(encode.mentions([...this.claims]))
    this.claims.clear()
  }

  /** The readable copy now, when this writer changed something since the last (the page is hidden, or left). */
  flush() {
    if (this.snap.status === 'live' && this.snap.canWrite && this.editedSinceReadable) this.sendReadable()
  }

  /** On leaving: the readable copy when this writer changed something since the last, and the caret's removal. */
  leave() {
    if (this.snap.status !== 'live') return
    this.flush()
    if (this.awareness.getLocalState() !== null) {
      this.awareness.setLocalState(null)
      this.send(encode.awareness(encodeAwarenessUpdate(this.awareness, [this.doc.clientID])))
    }
  }

  destroy() {
    if (this.destroyed) return
    this.leave()
    this.destroyed = true
    if (this.retry) clearTimeout(this.retry)
    if (this.awarenessTimer) clearTimeout(this.awarenessTimer)
    if (this.reconnectedTimer) clearTimeout(this.reconnectedTimer)
    if (this.readableTimer) clearTimeout(this.readableTimer)
    this.doc.off('update', this.onDocUpdate)
    this.awareness.off('update', this.onAwarenessUpdate)
    this.awareness.destroy()
    const s = this.socket
    this.socket = null
    s?.close(1000)
    this.listeners.clear()
  }
}

/** Whether `local` holds a clock the server's vector does not. */
function ahead(local: Uint8Array, server: Uint8Array): boolean {
  const l = Y.decodeStateVector(local)
  const s = Y.decodeStateVector(server)
  for (const [client, clock] of l) if (clock > (s.get(client) ?? 0)) return true
  return false
}
