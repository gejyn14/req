import { createContext, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { platform } from '../platform'
import { SyncSocket, type SocketStatus } from './SyncSocket'

const SyncContext = createContext<SyncSocket | null>(null)
const NotifyContext = createContext<(text: string) => void>(() => {})
const TOAST_MS = 5000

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
      <NotifyProvider>{children}</NotifyProvider>
      <ReloadBar socket={socket} />
    </SyncContext.Provider>
  )
}

/** A short message at the bottom of the page that goes away by itself (never alert). */
export function useNotify(): (text: string) => void {
  return useContext(NotifyContext)
}

/** Holds the toasts {@link useNotify} shows: the last three, each for 5 seconds. */
export function NotifyProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<{ id: number; text: string }[]>([])
  const seq = useRef(0)
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>())
  useEffect(() => {
    const all = timers.current
    return () => all.forEach(clearTimeout)
  }, [])
  const notify = useCallback((text: string) => {
    const id = ++seq.current
    setToasts((t) => [...t, { id, text }].slice(-3))
    const timer = setTimeout(() => {
      timers.current.delete(timer)
      setToasts((t) => t.filter((x) => x.id !== id))
    }, TOAST_MS)
    timers.current.add(timer)
  }, [])
  return (
    <NotifyContext.Provider value={notify}>
      {children}
      {toasts.length > 0 && (
        <div className="toasts">
          {toasts.map((t) => <div key={t.id} className="toast" role="status">{t.text}</div>)}
        </div>
      )}
    </NotifyContext.Provider>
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
