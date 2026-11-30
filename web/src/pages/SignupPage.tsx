import { useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import { ApiError, api } from '../api/http'
import type { Role } from '../api/types'
import { ErrorNote } from '../ui/State'

/** The roles a person may ask for (req.auth.SignupService.REQUESTABLE): never a staff one. */
export const WISHED: { value: Role; label: string }[] = [
  { value: 'BUSINESS', label: '현업' },
  { value: 'BA', label: 'BA' },
  { value: 'DEV', label: '개발자' },
  { value: 'VIEWER', label: '조회' },
]

/** Under the login box: the way to 회원 가입 for someone with no account. */
export function SignupLink() {
  return <p className="authlink"><Link to="/signup">회원 가입</Link></p>
}

export const SENT = '가입 신청을 보냈습니다. 관리자가 승인하면 로그인할 수 있습니다.'

/**
 * 회원 가입 from the login page: a request, never an account. A 관리자 or PM approves it in 사용자 관리, and the person
 * then logs in with the password chosen here.
 */
export function SignupPage() {
  const [form, setForm] = useState({ login: '', displayName: '', department: '', password: '', again: '', role: '' })
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [sent, setSent] = useState(false)
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value })

  async function submit(e: FormEvent) {
    e.preventDefault()
    setError('')
    if (form.password !== form.again) {
      setError('비밀번호와 비밀번호 확인이 다릅니다.')
      return
    }
    setBusy(true)
    try {
      const { login, displayName, department, password, role } = form
      await api.post('/api/auth/signup', { login, displayName, department, password, role })
      setSent(true)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '가입 신청을 보내지 못했습니다. 잠시 뒤 다시 해 보세요.')
    } finally {
      setBusy(false)
    }
  }

  if (sent) {
    return (
      <main className="center-card loginpage">
        <img src="/brand/kiwoom-combination.svg" alt="키움증권" width={103} height={32} />
        <section className="card" aria-labelledby="signup-title">
          <h2 id="signup-title">회원 가입</h2>
          <p className="notice" role="status">{SENT}</p>
          <Link className="btn primary" to="/login">로그인 화면으로</Link>
        </section>
      </main>
    )
  }

  const ready = form.login.trim() && form.displayName.trim() && form.password && form.again && form.role
  return (
    <main className="center-card loginpage">
      <img src="/brand/kiwoom-combination.svg" alt="키움증권" width={103} height={32} />
      <form className="card" aria-labelledby="signup-title" onSubmit={submit}>
        <div className="brand">
          <span className="logo">req</span>
          <span className="proj">요구사항 관리</span>
        </div>
        <h2 id="signup-title">회원 가입</h2>
        <p className="meta">보낸 신청은 관리자가 승인해야 계정이 됩니다. 승인되면 여기서 정한 비밀번호로 로그인합니다.</p>
        <label className="field">
          <span>아이디</span>
          <input className="inp" value={form.login} onChange={set('login')} autoComplete="username" spellCheck={false} maxLength={50} autoFocus />
        </label>
        <label className="field">
          <span>이름</span>
          <input className="inp" value={form.displayName} onChange={set('displayName')} autoComplete="name" maxLength={50} />
        </label>
        <label className="field">
          <span>부서</span>
          <input className="inp" value={form.department} onChange={set('department')} autoComplete="organization-title" maxLength={100} />
        </label>
        <p className="meta">비밀번호는 10자 이상, 문자와 숫자를 모두 포함하고 아이디와 달라야 합니다.</p>
        <label className="field">
          <span>비밀번호</span>
          <input className="inp" type="password" value={form.password} onChange={set('password')} autoComplete="new-password" />
        </label>
        <label className="field">
          <span>비밀번호 확인</span>
          <input className="inp" type="password" value={form.again} onChange={set('again')} autoComplete="new-password" />
        </label>
        <fieldset className="choices">
          <legend>희망 역할</legend>
          {WISHED.map((r) => (
            <label key={r.value} className="check">
              <input type="radio" name="role" value={r.value} checked={form.role === r.value} onChange={set('role')} />
              {r.label}
            </label>
          ))}
        </fieldset>
        {error && <ErrorNote>{error}</ErrorNote>}
        <button className="btn primary" type="submit" disabled={busy || !ready}>가입 신청</button>
      </form>
      <p className="authlink"><Link to="/login">로그인 화면으로</Link></p>
    </main>
  )
}
