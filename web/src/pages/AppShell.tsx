import { useEffect, useState } from 'react'
import { Link, Navigate, NavLink, Outlet, useLocation } from 'react-router'
import { useAuth } from '../auth/AuthContext'
import { BizProvider, useBiz } from '../biz/BizContext'
import { FeedbackButton } from '../feedback/FeedbackButton'
import { HelpLink } from '../help/HelpLink'
import { Bell } from '../inbox/Bell'
import { loadMeta, type ItemKind, type Meta } from '../meta'
import { useOsNotify } from '../notify/osNotify'
import { SearchBox } from '../search/SearchBox'
import { SyncProvider, useSync } from '../sync/SyncContext'

/** Top bar (brand, project, 업무 filter, user menu) and the left list menu around every signed-in page. */
export function AppShell() {
  const { user } = useAuth()
  const location = useLocation()

  if (user === undefined) return null
  if (user === null) return <Navigate to="/login" replace />
  if (user.mustChangePassword && location.pathname !== '/password') return <Navigate to="/password" replace />
  // Until the forced change is done every other API answers 403, so nothing else loads (or opens the socket) yet.
  if (user.mustChangePassword) return <Outlet />

  return (
    <BizProvider>
      <SyncProvider>
        <Shell />
      </SyncProvider>
    </BizProvider>
  )
}

const LIST_GROUPS: { title: string; kind: ItemKind }[] = [
  { title: '요구사항', kind: 'REQUIREMENT' },
  { title: '산출물', kind: 'DELIVERABLE' },
  { title: '하위 목록', kind: 'CHILD' },
]

/** The lists by group, labelled from /api/meta, then 관리 for admins. */
export function SideNav({ admin }: { admin: boolean }) {
  const [meta, setMeta] = useState<Meta | null>(null)
  useEffect(() => {
    loadMeta().then(setMeta, () => {})
  }, [])
  return (
    <nav className="side" aria-label="목록">
      {LIST_GROUPS.map((g) => (
        <section key={g.kind}>
          <h3>{g.title}</h3>
          <ul>
            {meta?.itemTypes.filter((t) => t.kind === g.kind).map((t) => (
              <li key={t.code}><NavLink to={`/lists/${t.code}`}>{t.label}</NavLink></li>
            ))}
            {g.kind === 'REQUIREMENT' && <li><NavLink to="/trace-matrix">요구사항추적표</NavLink></li>}
            {g.kind === 'DELIVERABLE' && (
              <>
                <li><NavLink to="/erd/logical">논리 ERD</NavLink></li>
                <li><NavLink to="/erd/physical">물리 ERD</NavLink></li>
              </>
            )}
          </ul>
        </section>
      ))}
      <section>
        <h3>보고</h3>
        <ul>
          <li><NavLink to="/status" end>현황</NavLink></li>
          <li><NavLink to="/status/weekly">주간 보고</NavLink></li>
        </ul>
      </section>
      <section>
        <h3>합의</h3>
        <ul>
          <li><NavLink to="/baselines">기준선</NavLink></li>
        </ul>
      </section>
      {admin && (
        <section>
          <h3>관리</h3>
          <ul>
            <li><NavLink to="/admin/project">프로젝트 관리</NavLink></li>
            <li><NavLink to="/admin/templates">템플릿 관리</NavLink></li>
            <li><NavLink to="/admin/users">사용자 관리</NavLink></li>
            <li><NavLink to="/admin/usage">사용 현황</NavLink></li>
            <li><NavLink to="/admin/feedback">의견</NavLink></li>
          </ul>
        </section>
      )}
    </nav>
  )
}

function Shell() {
  const { user, logout } = useAuth()
  const { project, bizList, bizId, setBiz } = useBiz()
  useOsNotify(project?.id, useSync())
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
        <SearchBox projectId={project?.id} />
        <div className="grow" />
        <div className="usermenu">
          <span className="who">{user.displayName}</span>
          <span className="rolechip">{user.roleLabel}</span>
          <Bell projectId={project?.id} />
          <HelpLink />
          <FeedbackButton projectId={project?.id} />
          <Link className="btn ghost sm" to="/password">비밀번호 변경</Link>
          <button className="btn sm" type="button" onClick={() => void logout()}>로그아웃</button>
        </div>
      </header>
      <div className="appbody">
        <SideNav admin={user.role === 'ADMIN'} />
        <main>
          <Outlet />
        </main>
      </div>
    </div>
  )
}
