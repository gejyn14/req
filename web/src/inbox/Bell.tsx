import { useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router'
import { useSync } from '../sync/SyncContext'
import { InboxPanel, type InboxView } from './InboxPanel'
import { useUnread, type InboxSocket } from './useUnread'

const VIEWS: InboxView[] = ['notes', 'confirm', 'recheck']

/**
 * The top bar's bell: the unread count, live, and the panel of notifications and to-do lists under it. A link with
 * `?inbox=confirm` (or `recheck`, `notes`) opens it on that list.
 */
export function Bell({ projectId }: { projectId: number | undefined }) {
  return <BellView projectId={projectId} socket={useSync()} />
}

export function BellView({ projectId, socket }: { projectId: number | undefined; socket: InboxSocket | null }) {
  const [unread, refresh] = useUnread(projectId, socket)
  const [open, setOpen] = useState(false)
  const [initial, setInitial] = useState<InboxView>('notes')
  const box = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)

  const [params, setParams] = useSearchParams()
  const asked = params.get('inbox') as InboxView | null
  useEffect(() => {
    if (asked === null || !VIEWS.includes(asked)) return
    setInitial(asked)
    setOpen(true)
    setParams((p) => {
      p.delete('inbox')
      return p
    }, { replace: true })
  }, [asked, setParams])

  useEffect(() => {
    if (!open) return
    const outside = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false)
    }
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      setOpen(false)
      button.current?.focus()
    }
    document.addEventListener('mousedown', outside)
    document.addEventListener('keydown', esc)
    return () => {
      document.removeEventListener('mousedown', outside)
      document.removeEventListener('keydown', esc)
    }
  }, [open])

  return (
    <div className="bell" ref={box}>
      <button ref={button} type="button" className="btn ghost sm bellbtn" aria-label={unread > 0 ? `알림 ${unread}건 읽지 않음` : '알림'}
        aria-expanded={open} aria-haspopup="dialog" onClick={() => {
          setInitial('notes')
          setOpen((o) => !o)
        }}>
        <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
          <path fill="currentColor" d="M8 1.5a4.5 4.5 0 0 0-4.5 4.5v2.6L2 11v1h12v-1l-1.5-2.4V6A4.5 4.5 0 0 0 8 1.5ZM6.3 13a1.8 1.8 0 0 0 3.4 0Z" />
        </svg>
        {unread > 0 && <span className="bellcount">{unread > 99 ? '99+' : unread}</span>}
      </button>
      {open && projectId !== undefined && <InboxPanel key={initial} projectId={projectId} initial={initial} onClose={() => setOpen(false)} onRead={refresh} />}
    </div>
  )
}
