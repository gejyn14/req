import { ChevronDown, LogOut, MessageSquarePlus, Shuffle, UserCog } from 'lucide-react'
import { useRef, useState, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { api, ApiError } from '../api/http'
import { useSignedIn } from '../auth/AuthContext'
import { ErrorNote } from '../ui/State'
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
        <SwitchVariant />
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
          <SwitchVariant inMenu />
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

/**
 * 화면 A/B 바꾸기, for a 관리자: their own account to the other screens (PATCH /api/admin/users/{id}), then the app opens
 * again on them. Nothing for anyone else. `inMenu`: an item of the name's menu, not a button of the bar.
 */
function SwitchVariant({ inMenu }: { inMenu?: boolean }) {
  const user = useSignedIn()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  if (user?.role !== 'ADMIN') return null
  const next = user.uiVariant === 'B' ? 'A' : 'B'
  const go = async () => {
    setBusy(true)
    setError('')
    try {
      await api.patch(`/api/admin/users/${user.id}`, { uiVariant: next })
      window.location.assign('/')
    } catch (e) {
      setBusy(false)
      setError(e instanceof ApiError ? e.message : '화면을 바꾸지 못했습니다. 잠시 뒤 다시 해 보세요.')
    }
  }
  return (
    <>
      <button type="button" role={inMenu ? 'menuitem' : undefined} className={inMenu ? 'mitem' : 'btn ghost sm'} disabled={busy}
        title={`지금 화면 ${user.uiVariant ?? 'A'}`} onClick={() => void go()}><Shuffle />화면 A/B 바꾸기</button>
      {error && <ErrorNote inline>{error}</ErrorNote>}
    </>
  )
}
