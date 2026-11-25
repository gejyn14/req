import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '../api/http'
import type { MsgOf, SocketState } from '../sync/SyncSocket'

/** What the bell needs of the SyncSocket. */
export interface InboxSocket {
  on(t: 'inbox', h: (m: MsgOf<'inbox'>) => void): () => void
  onState(h: (s: SocketState) => void): () => void
}

/**
 * The user's unread notifications in the project: asked on mount and after every reconnect (pushes sent while offline
 * are lost), then replaced by each `inbox` push. `refresh` asks again.
 */
export function useUnread(projectId: number | undefined, socket: InboxSocket | null): [number, () => void] {
  const [unread, setUnread] = useState(0)
  // A push newer than an answer in flight wins: the answer may predate it.
  const pushes = useRef(0)
  const refresh = useCallback(() => {
    if (projectId === undefined) return
    const at = pushes.current
    api.get<{ unread: number }>(`/api/projects/${projectId}/notifications/unread`).then(
      (r) => pushes.current === at && setUnread(r.unread),
      () => {},
    )
  }, [projectId])
  useEffect(() => {
    setUnread(0)
    refresh()
  }, [refresh])
  useEffect(() => {
    if (!socket || projectId === undefined) return
    const offPush = socket.on('inbox', (m) => {
      if (m.project !== projectId) return
      pushes.current++
      setUnread(m.unread)
    })
    const offState = socket.onState((s) => s === 'open' && refresh())
    return () => {
      offPush()
      offState()
    }
  }, [socket, projectId, refresh])
  return [unread, refresh]
}
