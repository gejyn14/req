import { useCallback, useEffect, useRef, useState } from 'react'
import type { ClientMsg, ListKeyMsg, MsgOf, PresenceChange, PresenceUser } from './SyncSocket'

/** What presence needs from the socket. */
export interface PresenceSocket {
  send(m: ClientMsg): boolean
  on(t: 'presence', h: (m: MsgOf<'presence'>) => void): () => void
}

/** The cell this user is on, by item id and column key. */
export interface FocusCell {
  id: number
  key: string
}

/** At most one focus message per this many ms (the server flushes presence as often). */
export const FOCUS_THROTTLE_MS = 100

const NO_USERS: PresenceUser[] = []
const keyOf = (k: ListKeyMsg | null) => (k ? `${k.project}:${k.type}:${k.parent ?? ''}` : '')

/** The users after a presence message: a whole list replaces them; a change adds, moves and drops. By id, as the server orders them. */
function applyPresence(users: PresenceUser[], m: PresenceChange): PresenceUser[] {
  if (m.users) return m.users
  const byId = new Map(users.map((u) => [u.id, u]))
  for (const id of m.left ?? []) byId.delete(id)
  for (const u of m.joined ?? []) byId.set(u.id, u)
  for (const mv of m.moved ?? []) {
    const u = byId.get(mv.id)
    if (u) byId.set(mv.id, { ...u, item: mv.item, field: mv.field })
  }
  return [...byId.values()].sort((a, b) => a.id - b.id)
}

/**
 * Presence in one list (req.sync.PresenceTracker): who is viewing it and on which cell, and `focus` to say where this
 * user is (null: in the list on no cell, as on blur). The socket gets one focus per change, at most one per 100ms
 * with the latest cell sent last, and only while the list is `live` (the server takes focus only from a subscribed
 * socket); it is sent again after each new subscription. Leaving the list needs nothing: the unsub drops it. While the
 * list is not live it shows nobody; each subscription brings the whole list, empty or not.
 */
export function usePresence(socket: PresenceSocket | null, key: ListKeyMsg | null, live: boolean): {
  users: PresenceUser[]
  focus: (cell: FocusCell | null) => void
} {
  const k = keyOf(key)
  const [state, setState] = useState<{ key: string; users: PresenceUser[] }>({ key: k, users: NO_USERS })
  const keyRef = useRef(key)
  keyRef.current = key
  useEffect(() => {
    if (!socket || !k) return
    return socket.on('presence', (m) => {
      if (keyOf(m) === k) setState((s) => ({ key: k, users: applyPresence(s.key === k ? s.users : NO_USERS, m) }))
    })
  }, [socket, k])

  const want = useRef<FocusCell | null>(null)
  /** What the server last got on this subscription (undefined: nothing yet). */
  const sent = useRef<string | undefined>(undefined)
  const lastAt = useRef(-Infinity)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const liveRef = useRef(live)
  const socketRef = useRef(socket)
  socketRef.current = socket

  const trySend = useCallback(() => {
    const s = socketRef.current
    const list = keyRef.current
    if (!liveRef.current || !s || !list) return
    const v = want.current
    const text = v ? `${v.id}|${v.key}` : ''
    if (text === sent.current) return
    const wait = lastAt.current + FOCUS_THROTTLE_MS - Date.now()
    if (wait > 0) {
      timer.current ??= setTimeout(() => {
        timer.current = null
        trySend()
      }, wait)
      return
    }
    if (s.send({ t: 'focus', project: list.project, type: list.type, parent: list.parent, item: v?.id ?? null, field: v?.key ?? null })) {
      sent.current = text
      lastAt.current = Date.now()
    }
  }, [])

  useEffect(() => {
    liveRef.current = live
    sent.current = undefined // a new subscription knows nothing of this user's cell
    if (live) trySend()
    // Not live (the socket dropped): who is there is unknown until the whole list that comes with the next subscription.
    else setState((s) => (s.key === k && s.users === NO_USERS ? s : { key: k, users: NO_USERS }))
  }, [live, k, trySend])

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
  }, [])

  const focus = useCallback((cell: FocusCell | null) => {
    want.current = cell
    trySend()
  }, [trySend])

  return { users: state.key === k ? state.users : NO_USERS, focus }
}
