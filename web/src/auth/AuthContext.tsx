import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { api, ApiError, setRedirect, setSignInAgain } from '../api/http'
import type { SessionUser } from '../api/types'
import { setVariant } from '../ab/variant'
import { forgetUsers } from '../lookups'
import { FormDialog } from '../ui/Dialog'
import { platform } from '../platform'
import { loginPath } from './next'

interface AuthState {
  /** undefined while the first /me call is running, null when signed out. */
  user: SessionUser | null | undefined
  login: (login: string, password: string) => Promise<SessionUser>
  logout: () => Promise<void>
  refresh: () => Promise<void>
}

const AuthContext = createContext<AuthState | null>(null)

export function AuthProvider({ children }: { children: ReactNode }) {
  const navigate = useNavigate()
  const location = useLocation()
  const here = useRef('')
  here.current = location.pathname + location.search + location.hash
  const [user, setUser] = useState<SessionUser | null | undefined>(undefined)
  const signedIn = useRef(user)
  signedIn.current = user
  /** Set while the session has ended under a signed-in page: answers the requests waiting on the question. */
  const [again, setAgain] = useState<((ok: boolean) => void) | null>(null)

  useEffect(() => {
    setRedirect((path) => navigate(path, { replace: true }))
    setSignInAgain(() => {
      // Someone at work logs in again over the page, which keeps what they were writing; nobody signed in yet goes to
      // the login page, and comes back to this address after it.
      if (signedIn.current) return new Promise<boolean>((resolve) => setAgain(() => resolve))
      setUser(null)
      // 회원 가입 is a page for those with no account: it stays.
      if (!here.current.startsWith('/signup')) navigate(loginPath(here.current), { replace: true })
      return Promise.resolve(false)
    })
  }, [navigate])

  const refresh = useCallback(async () => {
    try {
      const me = await api.get<SessionUser>('/api/auth/me')
      setVariant(me.uiVariant)
      setUser(me)
    } catch {
      setVariant('A')
      setUser(null)
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const login = useCallback(async (loginId: string, password: string) => {
    const keep = platform.isDesktop ? { keep: true } : {}
    const res = await api.post<{ user: SessionUser }>('/api/auth/login', { login: loginId, password, ...keep })
    forgetUsers()
    setVariant(res.user.uiVariant)
    setUser(res.user)
    return res.user
  }, [])

  const logout = useCallback(async () => {
    try {
      await api.post('/api/auth/logout')
    } finally {
      forgetUsers()
      setVariant('A')
      setUser(null)
      navigate('/login', { replace: true })
    }
  }, [navigate])

  const value = useMemo(() => ({ user, login, logout, refresh }), [user, login, logout, refresh])
  return (
    <AuthContext.Provider value={value}>
      {children}
      {again && user && (
        <SignInAgain login={user.login} signIn={login} onDone={(ok) => {
          setAgain(null)
          again(ok)
        }} />
      )}
    </AuthContext.Provider>
  )
}

/**
 * The session ended (30 idle minutes) under a page: log in again over it, and the requests that found out go again.
 * 취소 leaves the page as it is; its next save asks again.
 */
function SignInAgain({ login, signIn, onDone }: {
  login: string
  signIn: (login: string, password: string) => Promise<SessionUser>
  onDone: (ok: boolean) => void
}) {
  const [password, setPassword] = useState('')
  const done = useRef(false)
  return (
    <FormDialog title="오래 쉬어서 로그인이 풀렸습니다" note="쓰던 내용은 이 화면에 그대로 있습니다. 다시 로그인하면 바로 저장합니다."
      submitLabel="로그인하고 이어 쓰기" busyLabel="로그인하는 중…"
      onSubmit={async () => {
        try {
          await signIn(login, password)
          done.current = true
          return null
        } catch (e) {
          return e instanceof ApiError ? e.message : '로그인하지 못했습니다. 잠시 뒤 다시 해 보세요.'
        }
      }}
      onClose={() => onDone(done.current)}>
      <label className="field">
        <span>아이디</span>
        <input className="inp" value={login} readOnly autoComplete="username" />
      </label>
      <label className="field">
        <span>비밀번호</span>
        <input className="inp" type="password" value={password} onChange={(e) => setPassword(e.target.value)}
          autoComplete="current-password" data-autofocus="" />
      </label>
    </FormDialog>
  )
}

/** The signed-in user where there may be no AuthProvider (a page shown on its own): null then, or while unknown. */
export function useSignedIn(): SessionUser | null {
  return useContext(AuthContext)?.user ?? null
}

/** The auth state, or null outside an AuthProvider (a part tested on its own). */
export function useAuthMaybe(): AuthState | null {
  return useContext(AuthContext)
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth outside AuthProvider')
  return ctx
}
