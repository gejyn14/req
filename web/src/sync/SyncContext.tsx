import { createContext, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { onSignedInAgain } from '../api/http'
import { platform } from '../platform'
import { SyncSocket, type SocketStatus } from './SyncSocket'

const SyncContext = createContext<SyncSocket | null>(null)
/** A button a toast carries (되돌리기): it runs once and the toast goes. */
export interface NoticeAction {
  label: string
  run: () => void
}

export type Notify = (text: string, action?: NoticeAction) => void

const NotifyContext = createContext<Notify>(() => {})
const TOAST_MS = 5000
/** A toast with a button stays longer: there is something to do. */
const ACTION_TOAST_MS = 10000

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
    // The session ended and the person logged in again over the page: the socket closed for good then, so open it again.
    const offAgain = onSignedInAgain(() => s.connect())
    setSocket(s)
    return () => {
      offAgain()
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

/** A short message at the bottom of the page that goes away by itself (never alert), with a button when it carries one. */
export function useNotify(): Notify {
  return useContext(NotifyContext)
}

/** Holds the toasts {@link useNotify} shows: the last three, each for 5 seconds (10 with a button, longer while it has the focus). */
export function NotifyProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<{ id: number; text: string; action?: NoticeAction }[]>([])
  const seq = useRef(0)
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>())
  useEffect(() => {
    const all = timers.current
    return () => all.forEach(clearTimeout)
  }, [])
  const notify = useCallback((text: string, action?: NoticeAction) => {
    const id = ++seq.current
    setToasts((t) => [...t, { id, text, action }].slice(-3))
    const expire = (ms: number) => {
      const timer = setTimeout(() => {
        timers.current.delete(timer)
        // A toast whose button has the focus waits until the focus leaves it.
        if (document.activeElement?.closest(`[data-toast="${id}"]`)) return expire(1000)
        setToasts((t) => t.filter((x) => x.id !== id))
      }, ms)
      timers.current.add(timer)
    }
    expire(action ? ACTION_TOAST_MS : TOAST_MS)
  }, [])
  const run = (id: number, action: NoticeAction) => {
    setToasts((t) => t.filter((x) => x.id !== id))
    action.run()
  }
  return (
    <NotifyContext.Provider value={notify}>
      {children}
      {toasts.length > 0 && (
        <div className="toasts">
          {toasts.map((t) => (
            <div key={t.id} className={t.action ? 'toast withaction' : 'toast'} role="status" data-toast={t.id}>
              {t.text}
              {t.action && <button type="button" className="btn ghost sm" onClick={() => run(t.id, t.action!)}>{t.action.label}</button>}
            </div>
          ))}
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
      새 버전이 있습니다.{' '}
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
