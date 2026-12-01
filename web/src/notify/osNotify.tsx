import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router'
import { api } from '../api/http'
import type { NotificationView } from '../api/types'
import { sectionAnchor } from '../home/api'
import type { InboxSocket } from '../inbox/useUnread'
import { platform, type NotifyPermission } from '../platform'

const KEY = 'req.osNotify'

/** The user turned 브라우저 알림 on in this browser. The desktop app has them on until turned off. */
export function osNotifyOn(): boolean {
  try {
    const v = localStorage.getItem(KEY)
    return v === null ? platform.isDesktop : v === '1'
  } catch {
    return false
  }
}

export function setOsNotifyOn(on: boolean): void {
  try {
    if (on) localStorage.setItem(KEY, '1')
    else localStorage.setItem(KEY, '0')
  } catch {
    // storage blocked: the choice lasts until the page closes
  }
}

/** Where a note leads, as the bell opens it. */
export function noteLink(n: NotificationView): string {
  switch (n.opens) {
    case 'recheck':
      return '/?inbox=recheck'
    case 'my-items':
      return `/#${sectionAnchor('MY_ITEMS')}`
    case 'comments':
      return `/items/${n.item.id}?tab=comments`
    case 'document':
      return `/items/${n.item.id}?tab=document${n.thread ? `&thread=${n.thread}` : ''}`
    case 'history':
      return `/items/${n.item.id}?tab=history`
    case 'item':
      return `/items/${n.item.id}`
    case 'links':
      return `/notes/${n.id}`
  }
}

/**
 * While the tab is out of sight, each `inbox` push that carries a new note shows one OS notification with its text, if
 * the user turned them on and the browser allows them. A click brings the tab back on the note, and reads it.
 */
export function useOsNotify(projectId: number | undefined, socket: InboxSocket | null): void {
  const navigate = useNavigate()
  useEffect(() => {
    if (!socket || projectId === undefined) return
    return socket.on('inbox', (m) => {
      const n = m.note
      // The desktop app decides for itself: only while its window is in the background.
      const away = platform.isDesktop || platform.pageHidden()
      if (m.project !== projectId || !n || !away || !osNotifyOn() || platform.notifyPermission() !== 'granted') return
      platform.notify(n.summary, `${n.item.code} ${n.item.name ?? ''}`.trim(), {
        tag: `req-note-${n.id}`,
        onClick: () => {
          navigate(noteLink(n))
          api.post(`/api/notifications/${n.id}/read`).catch(() => {})
        },
      })
    })
  }, [socket, projectId, navigate])
}

const WHY_NOT: Partial<Record<NotifyPermission, string>> = {
  insecure: 'HTTPS로 접속해야 브라우저 알림을 받을 수 있습니다.',
  unsupported: '이 브라우저는 알림을 지원하지 않습니다.',
  denied: '이 사이트의 알림이 차단되어 있습니다. 브라우저 설정에서 허용하세요.',
}

/** 브라우저 알림 받기: turning it on asks the browser for permission the first time. */
export function OsNotifyToggle() {
  const [permission, setPermission] = useState(() => platform.notifyPermission())
  const [on, setOn] = useState(() => osNotifyOn() && permission === 'granted')
  const cannot = permission === 'insecure' || permission === 'unsupported'
  const [told, setTold] = useState(false)

  const change = async (want: boolean) => {
    const p = want ? await platform.requestNotifyPermission() : permission
    setPermission(p)
    const now = want && p === 'granted'
    if (want && p !== 'granted') setTold(true) // refused just now: say why at once
    setOsNotifyOn(now)
    setOn(now)
  }

  // Blocked, or not to be had here: a setting, not an error, so a short line that opens the why rather than a warning.
  const why = WHY_NOT[permission]
  if (why) {
    return (
      <div className="osnotify">
        <span className="meta">브라우저 알림 꺼짐 ·</span>
        <button type="button" className="linkbtn" aria-expanded={told} onClick={() => setTold(!told)}>켜는 방법</button>
        {told && <span className="meta" role="note">{why}</span>}
      </div>
    )
  }
  return (
    <div className="osnotify">
      <label>
        <input type="checkbox" checked={on} disabled={cannot} onChange={(e) => void change(e.target.checked)} /> {platform.isDesktop ? 'PC 알림 받기' : '브라우저 알림 받기'}
      </label>
    </div>
  )
}
