import { Link, Navigate, Outlet, useLocation } from 'react-router'
import { useAuth } from '../auth/AuthContext'

/** Top bar (brand, project, user menu) around every signed-in page. The 업무 filter joins it in Task 3. */
export function AppShell() {
  const { user, logout } = useAuth()
  const location = useLocation()

  if (user === undefined) return null
  if (user === null) return <Navigate to="/login" replace />
  if (user.mustChangePassword && location.pathname !== '/password') return <Navigate to="/password" replace />

  return (
    <div className="app">
      <header className="top">
        <div className="brand">
          <Link to="/" className="logo">req</Link>
          <span className="proj">신원장 프로젝트</span>
        </div>
        <nav className="topnav" aria-label="주 메뉴">
          {user.role === 'ADMIN' && <Link to="/admin/users">사용자 관리</Link>}
        </nav>
        <div className="grow" />
        <div className="usermenu">
          <span className="who">{user.displayName}</span>
          <span className="rolechip">{user.roleLabel}</span>
          <Link className="btn ghost sm" to="/password">비밀번호 변경</Link>
          <button className="btn sm" type="button" onClick={() => void logout()}>로그아웃</button>
        </div>
      </header>
      <main>
        <Outlet />
      </main>
    </div>
  )
}
