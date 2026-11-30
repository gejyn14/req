import { useState, type FormEvent } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import { ApiError } from '../api/http'
import { useAuth } from '../auth/AuthContext'
import { safeNext } from '../auth/next'
import { ErrorNote } from '../ui/State'
import { SignupLink } from './SignupPage'

function untilText(until: unknown): string {
  if (typeof until !== 'string') return ''
  const d = new Date(until)
  if (Number.isNaN(d.getTime())) return ''
  const f = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  })
  return ` (${f.format(d)}까지)`
}

/** 아이디 저장: the last 아이디 kept in this browser (or the desktop app) when the box was ticked at login. */
const SAVED_LOGIN = 'req.savedLogin'
const savedLogin = (): string => {
  try {
    return localStorage.getItem(SAVED_LOGIN) ?? ''
  } catch {
    return ''
  }
}
const keepLogin = (id: string | null) => {
  try {
    if (id) localStorage.setItem(SAVED_LOGIN, id)
    else localStorage.removeItem(SAVED_LOGIN)
  } catch {
    // A browser that keeps nothing asks for the 아이디 again next time.
  }
}

export function LoginPage() {
  const { login } = useAuth()
  const navigate = useNavigate()
  // A link opened with no session (링크 복사 in the messenger): after login, that page and not 내 할 일.
  const next = safeNext(useSearchParams()[0].get('next'))
  const [saved] = useState(savedLogin)
  const [id, setId] = useState(saved)
  const [remember, setRemember] = useState(saved !== '')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      const user = await login(id, password)
      keepLogin(remember ? id : null)
      navigate(user.mustChangePassword ? '/password' : next ?? '/', { replace: true })
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message + (err.code === 'LOCKED' ? untilText(err.extra.until) : ''))
      } else {
        setError('로그인하지 못했습니다. 잠시 뒤 다시 해 보세요.')
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="center-card loginpage">
      <img src="/brand/kiwoom-combination.svg" alt="키움증권" width={103} height={32} />
      <form className="card" onSubmit={submit}>
        <div className="brand">
          <span className="logo">req</span>
          <span className="proj">요구사항 관리</span>
        </div>
        {next && <p className="lognext">로그인하면 보던 화면으로 돌아갑니다.</p>}
        <label className="field">
          <span>아이디</span>
          <input className="inp" value={id} onChange={(e) => setId(e.target.value)} autoComplete="username" autoFocus={!saved} />
        </label>
        <label className="field">
          <span>비밀번호</span>
          <input className="inp" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" autoFocus={!!saved} />
        </label>
        <label className="check">
          <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
          아이디 저장
        </label>
        {error && <ErrorNote>{error}</ErrorNote>}
        <button className="btn primary" type="submit" disabled={busy || !id || !password}>로그인</button>
      </form>
      <SignupLink />
    </main>
  )
}
