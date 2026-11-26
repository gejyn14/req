import * as decoding from 'lib0/decoding'
import * as encoding from 'lib0/encoding'
import * as Y from 'yjs'
import type { MarkdownOut } from '../richtext/markdown'
import type { DocSocketLike } from './DocProvider'
import { ACK, AUTH, AWARENESS, COMPACT, MENTIONS, message, READABLE, READABLE_REQUEST, SYNC, SYNCED } from './protocol'

/** A page's markdown out for tests: chips by their label, no IO view's rows. */
export const PLAIN_OUT: MarkdownOut = {
  itemUrl: (id) => `http://req.test/items/${id}`,
  itemText: (_id, label) => label ?? '',
  userName: (_id, label) => label ?? '',
  ioTable: () => null,
}

/**
 * The document server's protocol in memory, for tests: numbers and stores each writer's update, relays it, answers
 * with ACK; refuses a reader's; sends a joiner the stored updates, a state vector and SYNCED. Messages go both ways on
 * the next microtask, as over a socket. Test-only: nothing in the app imports it.
 */
export class MemoryServer {
  readonly stored: { seq: number; update: Uint8Array; user: string }[] = []
  readonly readables: { seq: number; json: string; user: string }[] = []
  /** Each MENTIONS: who sent it, whom it names, and the seq the next update stored would get. */
  readonly mentions: { user: string; ids: number[]; next: number }[] = []
  private readonly sockets = new Set<MemorySocket>()
  private readonly presence = new Map<MemorySocket, Uint8Array>()
  /** While false, a socket that opens is closed at once (the network is down). */
  reachable = true

  constructor(private readonly writers: Set<string>) {}

  connector(user: string): (url: string) => DocSocketLike {
    return () => {
      const s = new MemorySocket(this, user)
      queueMicrotask(() => {
        if (!this.reachable) {
          s.dropped(1006)
          return
        }
        this.sockets.add(s)
        s.onopen?.()
        this.join(s)
      })
      return s
    }
  }

  /** Every open socket of the user loses its connection. */
  drop(user: string) {
    for (const s of [...this.sockets]) if (s.user === user) this.leave(s, 1006)
  }

  /** Asks the user's sockets for the readable copy, as the server does when the document is quiet. */
  askReadable(user: string) {
    for (const s of this.sockets) if (s.user === user) s.deliver(frame(READABLE_REQUEST, (e) => encoding.writeVarUint(e, this.head())))
  }

  head() {
    return this.stored.length
  }

  /** Everything stored, as one update. */
  state(): Uint8Array {
    return Y.mergeUpdates(this.stored.map((s) => s.update))
  }

  private join(s: MemorySocket) {
    for (const u of this.stored) s.deliver(syncMessage(2, u.update))
    s.deliver(syncMessage(0, Y.encodeStateVectorFromUpdate(this.state())))
    for (const p of this.presence.values()) s.deliver(frame(AWARENESS, (e) => encoding.writeVarUint8Array(e, p)))
    s.deliver(frame(SYNCED, (e) => {
      encoding.writeVarUint(e, this.head())
      encoding.writeVarUint(e, this.writers.has(s.user) ? 1 : 0)
    }))
  }

  leave(s: MemorySocket, code: number) {
    if (!this.sockets.delete(s)) return
    this.presence.delete(s)
    s.dropped(code)
  }

  receive(s: MemorySocket, bytes: Uint8Array) {
    if (!this.sockets.has(s)) return
    const d = decoding.createDecoder(bytes)
    const type = decoding.readVarUint(d)
    if (type === SYNC) {
      decoding.readVarUint(d)
      const update = decoding.readVarUint8Array(d)
      if (!this.writers.has(s.user)) {
        s.deliver(frame(AUTH, (e) => {
          encoding.writeVarUint(e, 0)
          encoding.writeVarString(e, '이 문서는 읽기만 할 수 있습니다.')
        }))
        return
      }
      this.stored.push({ seq: this.head() + 1, update, user: s.user })
      for (const o of this.sockets) if (o !== s) o.deliver(syncMessage(2, update))
      s.deliver(frame(ACK, (e) => encoding.writeVarUint(e, this.head())))
    } else if (type === AWARENESS) {
      const update = decoding.readVarUint8Array(d)
      this.presence.set(s, update)
      for (const o of this.sockets) if (o !== s) o.deliver(frame(AWARENESS, (e) => encoding.writeVarUint8Array(e, update)))
    } else if (type === READABLE) {
      const seq = decoding.readVarUint(d)
      this.readables.push({ seq, json: decoding.readVarString(d), user: s.user })
    } else if (type === MENTIONS) {
      const ids = Array.from({ length: decoding.readVarUint(d) }, () => decoding.readVarUint(d))
      this.mentions.push({ user: s.user, ids, next: this.head() + 1 })
    } else if (type !== COMPACT) {
      throw new Error(`unexpected message ${type}`)
    }
  }
}

function frame(type: number, write: (e: encoding.Encoder) => void): Uint8Array {
  return message((e) => {
    encoding.writeVarUint(e, type)
    write(e)
  })
}

function syncMessage(step: number, bytes: Uint8Array): Uint8Array {
  return frame(SYNC, (e) => {
    encoding.writeVarUint(e, step)
    encoding.writeVarUint8Array(e, bytes)
  })
}

class MemorySocket implements DocSocketLike {
  binaryType = 'arraybuffer'
  onopen: (() => void) | null = null
  onmessage: ((e: { data: ArrayBuffer | Uint8Array }) => void) | null = null
  onclose: ((e: { code: number }) => void) | null = null
  onerror: (() => void) | null = null
  private open = true

  constructor(private readonly server: MemoryServer, readonly user: string) {}

  send(data: Uint8Array) {
    if (!this.open) return
    const copy = data.slice()
    queueMicrotask(() => this.server.receive(this, copy))
  }

  close(code = 1000) {
    this.server.leave(this, code)
    this.dropped(code)
  }

  deliver(bytes: Uint8Array) {
    queueMicrotask(() => {
      if (this.open) this.onmessage?.({ data: bytes })
    })
  }

  dropped(code: number) {
    if (!this.open) return
    this.open = false
    queueMicrotask(() => this.onclose?.({ code }))
  }
}
