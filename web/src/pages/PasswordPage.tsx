import { useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router'
import { ApiError, api } from '../api/http'
import { useAuth } from '../auth/AuthContext'
import { ErrorNote } from '../ui/State'

/** The page a temporary password leads to; 내 계정 holds the same form beside AI 연결. */
export function PasswordPage() {
  const navigate = useNavigate()
  return (
    <div className="center-card">
      <PasswordForm onDone={() => navigate('/', { replace: true })} />
    </div>
  )
}

/**
 * 비밀번호 변경: `onDone` runs once the new password is set; `autoFocus` puts the cursor in its first box. `heading`: h3
 * under a page's own title (내 계정).
 */
export function PasswordForm({ onDone, autoFocus = true, heading: Heading = 'h2' }: {
  onDone: () => void
  autoFocus?: boolean
  heading?: 'h2' | 'h3'
}) {
  const { user, refresh } = useAuth()
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [again, setAgain] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const forced = user?.mustChangePassword ?? false

  async function submit(e: FormEvent) {
    e.preventDefault()
    setError('')
    if (next !== again) {
      setError('새 비밀번호와 확인이 다릅니다.')
      return
    }
    setBusy(true)
    try {
      await api.post('/api/auth/password', { current, next })
      await refresh()
      setCurrent('')
      setNext('')
      setAgain('')
      onDone()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '비밀번호를 바꾸지 못했습니다. 잠시 뒤 다시 해 보세요.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="card" aria-labelledby="password-title" onSubmit={submit}>
      <Heading id="password-title">비밀번호 변경</Heading>
      {forced && <p className="meta">임시 비밀번호로 로그인했습니다. 새 비밀번호를 정해야 계속 사용할 수 있습니다.</p>}
      <p className="meta">10자 이상, 문자와 숫자를 모두 포함하고 아이디와 달라야 합니다.</p>
      <label className="field">
        <span>현재 비밀번호</span>
        <input className="inp" type="password" value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" autoFocus={autoFocus} />
      </label>
      <label className="field">
        <span>새 비밀번호</span>
        <input className="inp" type="password" value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" />
      </label>
      <label className="field">
        <span>새 비밀번호 확인</span>
        <input className="inp" type="password" value={again} onChange={(e) => setAgain(e.target.value)} autoComplete="new-password" />
      </label>
      {error && <ErrorNote>{error}</ErrorNote>}
      <button className="btn primary" type="submit" disabled={busy || !current || !next || !again}>변경</button>
    </form>
  )
}
