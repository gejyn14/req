import { createContext, useContext, useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import { SyncSocket, type SocketStatus } from './SyncSocket'

const SyncContext = createContext<SyncSocket | null>(null)

const CLOSED: SocketStatus = { state: 'closed', reloadAvailable: false }
const noSubscribe = () => () => {}
const closedStatus = () => CLOSED

/** One SyncSocket for the signed-in app, closed when the user leaves it. */
export function SyncProvider({ children }: { children: ReactNode }) {
  const [socket, setSocket] = useState<SyncSocket | null>(null)
  useEffect(() => {
    const s = new SyncSocket()
    s.connect()
    setSocket(s)
    return () => {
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

export function useSyncStatus(socket: SyncSocket | null): SocketStatus {
  return useSyncExternalStore(socket?.subscribeStatus ?? noSubscribe, socket?.getStatus ?? closedStatus)
}

/** The server runs a newer build: offer a reload, never force one (an edit may be in progress). */
function ReloadBar({ socket }: { socket: SyncSocket | null }) {
  const { reloadAvailable } = useSyncStatus(socket)
  if (!reloadAvailable) return null
  return (
    <div className="reloadbar" role="status">
      새 버전이 있습니다 ·{' '}
      <button type="button" className="btn ghost sm" onClick={() => window.location.reload()}>
        새로고침
      </button>
    </div>
  )
}
