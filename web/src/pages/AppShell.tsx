import { Link, Navigate, Outlet, useLocation } from 'react-router'
import { useAuth } from '../auth/AuthContext'
import { BizProvider, useBiz } from '../biz/BizContext'

/** Top bar (brand, project, 업무 filter, user menu) around every signed-in page. */
export function AppShell() {
  const { user } = useAuth()
  const location = useLocation()

  if (user === undefined) return null
  if (user === null) return <Navigate to="/login" replace />
  if (user.mustChangePassword && location.pathname !== '/password') return <Navigate to="/password" replace />

  return (
    <BizProvider>
      <Shell />
    </BizProvider>
  )
}

function Shell() {
  const { user, logout } = useAuth()
  const { project, bizList, bizId, setBiz } = useBiz()
  if (!user) return null

  return (
    <div className="app">
      <header className="top">
        <div className="brand">
          <Link to="/" className="logo">req</Link>
          <span className="proj">{project ? `${project.name} 프로젝트` : ''}</span>
          <select className="sel" aria-label="업무" value={bizId ?? ''}
            onChange={(e) => setBiz(e.target.value === '' ? null : Number(e.target.value))}>
            <option value="">전체</option>
            {bizList.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        </div>
        <nav className="topnav" aria-label="주 메뉴">
          {user.role === 'ADMIN' && <Link to="/admin/project">프로젝트 관리</Link>}
          {user.role === 'ADMIN' && <Link to="/admin/templates">템플릿 관리</Link>}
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
