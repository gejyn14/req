import { ChevronDown, LogOut, MessageSquarePlus, UserCog } from 'lucide-react'
import { useRef, useState, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { FeedbackButton, FeedbackDialog } from '../feedback/FeedbackButton'
import { HelpLink } from '../help/HelpLink'
import { Bell } from '../inbox/Bell'
import { Popup } from '../ui/Popup'

/** Below this width the top bar's 의견 보내기, 내 계정 and 로그아웃 go into a menu on the name, so the bar keeps one row. */
export const NARROW = '(max-width: 1199px)'

function subscribe(change: () => void): () => void {
  const m = typeof window.matchMedia === 'function' ? window.matchMedia(NARROW) : null
  m?.addEventListener('change', change)
  return () => m?.removeEventListener('change', change)
}

/** Whether the window is narrower than {@link NARROW}; false where the browser cannot say. */
export function useNarrow(): boolean {
  return useSyncExternalStore(subscribe, () => typeof window.matchMedia === 'function' && window.matchMedia(NARROW).matches, () => false)
}

/**
 * The top bar's right end: who is signed in, the bell, 도움말, then 의견 보내기, 내 계정 and 로그아웃; under 1200px those
 * three are a menu on the name ("김민준 · BA").
 */
export function UserMenu({ name, role, projectId, onLogout }: { name: string; role: string; projectId?: number; onLogout: () => void }) {
  const narrow = useNarrow()
  const [open, setOpen] = useState(false)
  const [feedback, setFeedback] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  if (!narrow) {
    return (
      <div className="usermenu">
        <span className="who">{name}</span>
        <span className="rolechip">{role}</span>
        <Bell projectId={projectId} />
        <HelpLink />
        <FeedbackButton projectId={projectId} />
        <Link className="btn ghost sm" to="/account" title="비밀번호 변경, AI 연결"><UserCog />내 계정</Link>
        <button className="btn sm" type="button" onClick={onLogout}><LogOut />로그아웃</button>
      </div>
    )
  }
  const close = () => setOpen(false)
  return (
    <div className="usermenu">
      <Bell projectId={projectId} />
      <HelpLink />
      <button ref={button} type="button" className="btn ghost sm whobtn" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="who">{name}</span> · {role}<ChevronDown />
      </button>
      {open && button.current && (
        <Popup label="내 메뉴" role="menu" anchor={button.current} align="end" width={180} trigger={button.current} className="colmenu umenu" onClose={close}>
          <button type="button" role="menuitem" className="mitem" onClick={() => {
            close()
            setFeedback(true)
          }}><MessageSquarePlus />의견 보내기</button>
          <Link role="menuitem" className="mitem" to="/account" title="비밀번호 변경, AI 연결" onClick={close}><UserCog />내 계정</Link>
          <div className="msep" role="separator" />
          <button type="button" role="menuitem" className="mitem" onClick={() => {
            close()
            onLogout()
          }}><LogOut />로그아웃</button>
        </Popup>
      )}
      {feedback && <FeedbackDialog projectId={projectId} onClosed={() => setFeedback(false)} />}
    </div>
  )
}
