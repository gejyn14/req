import * as decoding from 'lib0/decoding'
import * as encoding from 'lib0/encoding'

/**
 * The messages of /ws/doc/{itemId} (req.doc.YProtocol). 0 to 3 are y-websocket's, as y-protocols writes them; 100 and
 * up are the server's own. A frame from the server may hold several messages one after another; the client sends one
 * per frame.
 */
export const SYNC = 0
export const AWARENESS = 1
export const AUTH = 2
export const QUERY_AWARENESS = 3
export const SYNCED = 100
export const ACK = 101
export const COMPACT_REQUEST = 102
export const COMPACT = 103
export const COMPACTED = 104
export const READABLE_REQUEST = 105
export const READABLE = 106
export const MENTIONS = 107
/** The most people one MENTIONS names (req.doc.YProtocol.MAX_MENTIONS). */
export const MAX_MENTIONS = 1000
const STEP1 = 0
const STEP2 = 1
const UPDATE = 2

export type ServerMessage =
  /** The server's state vector, after the stored state: what the client answers with its own changes. */
  | { t: 'step1'; stateVector: Uint8Array }
  /** Stored state or a relayed change. */
  | { t: 'update'; update: Uint8Array }
  | { t: 'awareness'; update: Uint8Array }
  | { t: 'denied'; reason: string }
  /** The stored state has all come; `head` is the last stored update it holds. */
  | { t: 'synced'; head: number; canWrite: boolean }
  /** The oldest change not yet answered is stored as update `seq`. */
  | { t: 'ack'; seq: number }
  | { t: 'compactRequest'; seq: number }
  | { t: 'compacted'; seq: number; kept: boolean }
  | { t: 'readableRequest'; seq: number }

/** Every message of one frame, in order. Throws on bytes that are not messages. */
export function readFrame(frame: Uint8Array): ServerMessage[] {
  const d = decoding.createDecoder(frame)
  const out: ServerMessage[] = []
  while (decoding.hasContent(d)) {
    const type = decoding.readVarUint(d)
    switch (type) {
      case SYNC: {
        const step = decoding.readVarUint(d)
        const bytes = decoding.readVarUint8Array(d)
        if (step === STEP1) out.push({ t: 'step1', stateVector: bytes })
        else if (step === STEP2 || step === UPDATE) out.push({ t: 'update', update: bytes })
        else throw new Error(`unknown sync step ${step}`)
        break
      }
      case AWARENESS:
        out.push({ t: 'awareness', update: decoding.readVarUint8Array(d) })
        break
      case AUTH:
        decoding.readVarUint(d)
        out.push({ t: 'denied', reason: decoding.readVarString(d) })
        break
      case SYNCED: {
        const head = decoding.readVarUint(d)
        out.push({ t: 'synced', head, canWrite: (decoding.readVarUint(d) & 1) === 1 })
        break
      }
      case ACK:
        out.push({ t: 'ack', seq: decoding.readVarUint(d) })
        break
      case COMPACT_REQUEST:
        out.push({ t: 'compactRequest', seq: decoding.readVarUint(d) })
        break
      case COMPACTED: {
        const seq = decoding.readVarUint(d)
        out.push({ t: 'compacted', seq, kept: decoding.readVarUint(d) === 1 })
        break
      }
      case READABLE_REQUEST:
        out.push({ t: 'readableRequest', seq: decoding.readVarUint(d) })
        break
      default:
        throw new Error(`unknown message ${type}`)
    }
  }
  return out
}

/**
 * A peer's awareness update, less any caret that lacks an end. The server relays awareness as it comes, and y-tiptap's
 * caret plugin reads `cursor.anchor` and `cursor.head` of every peer each time it paints: one caret without them throws
 * there and blanks the page of everyone in the document.
 */
export function withSaneCarets(update: Uint8Array): Uint8Array {
  const d = decoding.createDecoder(update)
  const entries: { client: number; clock: number; json: string }[] = []
  let dropped = false
  for (let n = decoding.readVarUint(d); n > 0; n--) {
    const client = decoding.readVarUint(d)
    const clock = decoding.readVarUint(d)
    let json = decoding.readVarString(d)
    const state = JSON.parse(json) as { cursor?: { anchor?: unknown; head?: unknown } | null } | null
    const c = state?.cursor
    if (c != null && !(isObject(c.anchor) && isObject(c.head))) {
      delete state!.cursor
      json = JSON.stringify(state)
      dropped = true
    }
    entries.push({ client, clock, json })
  }
  if (!dropped) return update
  return message((e) => {
    encoding.writeVarUint(e, entries.length)
    for (const x of entries) {
      encoding.writeVarUint(e, x.client)
      encoding.writeVarUint(e, x.clock)
      encoding.writeVarString(e, x.json)
    }
  })
}

const isObject = (v: unknown) => typeof v === 'object' && v !== null

export function message(write: (e: encoding.Encoder) => void): Uint8Array {
  const e = encoding.createEncoder()
  write(e)
  return encoding.toUint8Array(e)
}

export const encode = {
  update: (update: Uint8Array) => message((e) => {
    encoding.writeVarUint(e, SYNC)
    encoding.writeVarUint(e, UPDATE)
    encoding.writeVarUint8Array(e, update)
  }),
  awareness: (update: Uint8Array) => message((e) => {
    encoding.writeVarUint(e, AWARENESS)
    encoding.writeVarUint8Array(e, update)
  }),
  compact: (seq: number, state: Uint8Array, stateVector: Uint8Array) => message((e) => {
    encoding.writeVarUint(e, COMPACT)
    encoding.writeVarUint(e, seq)
    encoding.writeVarUint8Array(e, state)
    encoding.writeVarUint8Array(e, stateVector)
  }),
  readable: (seq: number, json: string) => message((e) => {
    encoding.writeVarUint(e, READABLE)
    encoding.writeVarUint(e, seq)
    encoding.writeVarString(e, json)
  }),
  /** The people whose @chips this client's next update puts in: they were named by this writer. */
  mentions: (users: number[]) => message((e) => {
    encoding.writeVarUint(e, MENTIONS)
    encoding.writeVarUint(e, users.length)
    for (const u of users) encoding.writeVarUint(e, u)
  }),
}
