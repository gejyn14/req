import { createContext, useContext, useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import { platform } from '../platform'
import { SyncSocket, type SocketStatus } from './SyncSocket'

const SyncContext = createContext<SyncSocket | null>(null)

const CLOSED: SocketStatus = { state: 'closed', reloadAvailable: false, unsaved: 0 }
const noSubscribe = () => () => {}
const closedStatus = () => CLOSED

type StatusSource = Pick<SyncSocket, 'getStatus' | 'subscribeStatus'>

/** One SyncSocket for the signed-in app, closed when the user leaves it. Leaving the page with unsaved edits asks first. */
export function SyncProvider({ children }: { children: ReactNode }) {
  const [socket, setSocket] = useState<SyncSocket | null>(null)
  useEffect(() => {
    const s = new SyncSocket()
    s.connect()
    const offUnload = platform.onBeforeUnload(() => s.getStatus().unsaved > 0)
    setSocket(s)
    return () => {
      offUnload()
      s.close()
      setSocket(null)
    }
  }, [])
  return (
    <SyncContext.Provider value={socket}>
      {children}
      <ReloadBar socket={socket} />
    </SyncContext.Provider>
  )
}

/** Null until the provider has created the socket. */
export function useSync(): SyncSocket | null {
  return useContext(SyncContext)
}

export function useSyncStatus(socket: StatusSource | null): SocketStatus {
  return useSyncExternalStore(socket?.subscribeStatus ?? noSubscribe, socket?.getStatus ?? closedStatus)
}

/**
 * The server runs a newer build: offer a reload, never force one (an edit may be in progress). The reload waits until
 * every batch is answered, so nothing typed is lost.
 */
export function ReloadBar({ socket }: { socket: (StatusSource & Pick<SyncSocket, 'whenSaved'>) | null }) {
  const { reloadAvailable } = useSyncStatus(socket)
  const [saving, setSaving] = useState(false)
  if (!reloadAvailable) return null
  const reload = () => {
    setSaving(true)
    void (socket ? socket.whenSaved() : Promise.resolve()).then(() => platform.reload())
  }
  return (
    <div className="reloadbar" role="status">
      새 버전이 있습니다 ·{' '}
      {saving ? (
        <span className="saving">저장 중…</span>
      ) : (
        <button type="button" className="btn ghost sm" onClick={reload}>
          새로고침
        </button>
      )}
    </div>
  )
}
