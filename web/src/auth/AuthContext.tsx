import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router'
import { api, setRedirect } from '../api/http'
import type { SessionUser } from '../api/types'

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
  const [user, setUser] = useState<SessionUser | null | undefined>(undefined)

  useEffect(() => {
    setRedirect((path) => {
      if (path === '/login') setUser(null)
      navigate(path, { replace: true })
    })
  }, [navigate])

  const refresh = useCallback(async () => {
    try {
      setUser(await api.get<SessionUser>('/api/auth/me'))
    } catch {
      setUser(null)
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const login = useCallback(async (loginId: string, password: string) => {
    const res = await api.post<{ user: SessionUser }>('/api/auth/login', { login: loginId, password })
    setUser(res.user)
    return res.user
  }, [])

  const logout = useCallback(async () => {
    try {
      await api.post('/api/auth/logout')
    } finally {
      setUser(null)
      navigate('/login', { replace: true })
    }
  }, [navigate])

  const value = useMemo(() => ({ user, login, logout, refresh }), [user, login, logout, refresh])
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

/** The signed-in user where there may be no AuthProvider (a page shown on its own): null then, or while unknown. */
export function useSignedIn(): SessionUser | null {
  return useContext(AuthContext)?.user ?? null
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth outside AuthProvider')
  return ctx
}
