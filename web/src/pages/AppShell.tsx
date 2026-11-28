import { useEffect, useState } from 'react'
import { Link, Navigate, NavLink, Outlet, useLocation } from 'react-router'
import type { Capability, Role } from '../api/types'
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
    <BizProvider own={user.bizIds}>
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

/** The lists a role works in every day, under 내 할 일; the rest fold under 더 보기. A role not here sees them all. */
const DAILY: Partial<Record<Role, string[]>> = { BUSINESS: ['BIZ_REQ', 'BA_REQ'] }

/** The pages of 관리, each shown to whoever holds its power. */
const ADMIN_PAGES: { to: string; label: string; needs: Capability }[] = [
  { to: '/admin/project', label: '프로젝트 관리', needs: 'REGISTER_TEAM' },
  { to: '/admin/templates', label: '템플릿 관리', needs: 'REGISTER_TEAM' },
  { to: '/admin/users', label: '사용자 관리', needs: 'REGISTER_TEAM' },
  { to: '/admin/usage', label: '사용 현황', needs: 'USAGE' },
  { to: '/admin/feedback', label: '의견', needs: 'FEEDBACK' },
]

/** The lists by group, labelled from /api/meta, then the 관리 pages the user may open; a 현업's few lists first and the rest folded. */
export function SideNav({ role, capabilities = [] }: { role: Role; capabilities?: Capability[] }) {
  const [meta, setMeta] = useState<Meta | null>(null)
  const { pathname } = useLocation()
  useEffect(() => {
    loadMeta().then(setMeta, () => {})
  }, [])
  const daily = DAILY[role]
  const admin = ADMIN_PAGES.filter((a) => capabilities.includes(a.needs))
  const lists = <ListGroups meta={meta} skip={daily ?? []} admin={admin} />
  if (!daily) return <nav className="side" aria-label="목록">{lists}</nav>
  const inFolded = /^\/(lists|trace-matrix|erd|status|baselines|admin)\b/.test(pathname) && !daily.some((c) => pathname === `/lists/${c}`)
  return (
    <nav className="side" aria-label="목록">
      <section>
        <ul>
          <li><NavLink to="/" end>내 할 일</NavLink></li>
          {daily.map((code) => (
            <li key={code}><NavLink to={`/lists/${code}`}>{meta?.itemTypes.find((t) => t.code === code)?.label ?? ''}</NavLink></li>
          ))}
        </ul>
      </section>
      <details className="sidemore" open={inFolded}>
        <summary>더 보기</summary>
        {lists}
      </details>
    </nav>
  )
}

function ListGroups({ meta, skip, admin }: { meta: Meta | null; skip: string[]; admin: typeof ADMIN_PAGES }) {
  return (
    <>
      {LIST_GROUPS.map((g) => (
        <section key={g.kind}>
          <h3>{g.title}</h3>
          <ul>
            {meta?.itemTypes.filter((t) => t.kind === g.kind && !skip.includes(t.code)).map((t) => (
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
      {admin.length > 0 && (
        <section>
          <h3>관리</h3>
          <ul>
            {admin.map((a) => <li key={a.to}><NavLink to={a.to}>{a.label}</NavLink></li>)}
          </ul>
        </section>
      )}
    </>
  )
}

function Shell() {
  const { user, logout } = useAuth()
  const { project, bizList, bizId, setBiz } = useBiz()
  useOsNotify(project?.id, useSync())
  if (!user) return null

  return (
    <div className="app">
      <a className="skip" href="#main" onClick={(e) => {
        e.preventDefault()
        document.getElementById('main')?.focus()
      }}>본문으로 건너뛰기</a>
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
        <SideNav role={user.role} capabilities={user.capabilities} />
        <main id="main" tabIndex={-1}>
          <Outlet />
        </main>
      </div>
    </div>
  )
}
