import { Fragment, useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import {
  Activity, AppWindow, Box, Boxes, ChartColumn, ChevronDown, ClipboardList, Ellipsis, FileCode, Flag,
  FlaskConical, FolderCog, House, LayoutTemplate, ListTodo, MessageCircle, MessageSquareText, Milestone, MonitorCog,
  Network, PanelLeftClose, PanelLeftOpen, Plug, Scale, Table, Users, Waypoints, Workflow, type LucideIcon,
} from 'lucide-react'
import { Link, Navigate, NavLink, Outlet, useLocation } from 'react-router'
import '../ab/ab.css'
import { usePageViews } from '../ab/pageViews'
import type { Capability, Role } from '../api/types'
import { useAuth } from '../auth/AuthContext'
import { loginPath } from '../auth/next'
import { BizProvider, useBiz } from '../biz/BizContext'
import { loadMeta, type ItemKind, type Meta } from '../meta'
import { useOsNotify } from '../notify/osNotify'
import { OpsBanner } from '../ops/OpsBanner'
import { SearchBox } from '../search/SearchBox'
import { Popup } from '../ui/Popup'
import { SyncProvider, useSync } from '../sync/SyncContext'
import { peekSide, setSideWidth, SIDE_DEFAULT, SIDE_MAX, SIDE_MIN, toggleSide, useSide } from '../ui/sideState'
import { useRouteTitle } from '../ui/title'
import { UserMenu } from './UserMenu'

/** Top bar (brand, 업무 filter, user menu) and the left list menu around every signed-in page. */
export function AppShell() {
  const { user } = useAuth()
  const location = useLocation()

  if (user === undefined) return null
  if (user === null) return <Navigate to={loginPath(location.pathname + location.search + location.hash)} replace />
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

/** 하위 목록 (속성, IO 항목, 컬럼) are not here: they open inside their 상위 문서. */
const LIST_GROUPS: { title: string; kind: ItemKind }[] = [
  { title: '요구사항', kind: 'REQUIREMENT' },
  { title: '산출물', kind: 'DELIVERABLE' },
]

/** The lists a role works in every day, under 내 할 일; the rest fold under 더 보기. A role not here sees them all. */
const DAILY: Partial<Record<Role, string[]>> = { BUSINESS: ['BIZ_REQ', 'BA_REQ'], DEV: ['BA_REQ', 'SCREEN', 'PROGRAM', 'TABLE'] }

/** The pages of 관리, each shown to whoever holds its power. */
const ADMIN_PAGES: { to: string; label: string; needs: Capability; icon: LucideIcon }[] = [
  { to: '/admin/project', label: '프로젝트 관리', needs: 'ADD_BIZ', icon: FolderCog },
  { to: '/admin/templates', label: '템플릿 관리', needs: 'REGISTER_TEAM', icon: LayoutTemplate },
  { to: '/admin/users', label: '사용자 관리', needs: 'REGISTER_TEAM', icon: Users },
  { to: '/admin/usage', label: '사용 현황', needs: 'USAGE', icon: Activity },
  { to: '/admin/feedback', label: '의견', needs: 'FEEDBACK', icon: MessageCircle },
]

/** Each list's mark in the menu. */
const TYPE_ICONS: Record<string, LucideIcon> = {
  GOAL: Flag, BIZ_REQ: MessageSquareText, BA_REQ: ClipboardList, IT_REQ: MonitorCog,
  ENTITY: Box, SCREEN: AppWindow, PROCESS: Workflow, PROGRAM: FileCode, INTERFACE: Plug, TABLE: Table, UNIT_TEST: FlaskConical, RULE: Scale,
}

/** The lists B moves under 요구사항: 명세 are written in them. */
const B_OWNERS = ['SCREEN', 'RULE']

/** B's 요구사항: 화면 and 업무 규칙 sit here because 명세 are written in them. The lists open the same grid pages as A's. */
const B_REQS: { to: string; label: string; icon: LucideIcon; type: string }[] = [
  { to: '/lists/BIZ_REQ', label: '요청', icon: MessageSquareText, type: 'BIZ_REQ' },
  { to: '/lists/SCREEN', label: '화면', icon: AppWindow, type: 'SCREEN' },
  { to: '/lists/RULE', label: '업무 규칙', icon: Scale, type: 'RULE' },
  { to: '/lists/BA_REQ', label: '명세', icon: ClipboardList, type: 'BA_REQ' },
]

/** B's 산출물, under one menu, grouped by what they describe in the order they are built. */
const B_DELIVERABLES: { label: string; hint: string; items: { to: string; label: string; types: string[] }[] }[] = [
  { label: '데이터', hint: '무엇을 저장하나', items: [
    { to: '/lists/ENTITY', label: '엔터티', types: ['ENTITY'] },
    { to: '/lists/TABLE', label: '테이블', types: ['TABLE'] },
    { to: '/erd/logical', label: 'ERD', types: ['ENTITY', 'TABLE'] },
  ] },
  { label: '처리', hint: '어떻게 처리하나', items: [
    { to: '/lists/PROCESS', label: '프로세스명세서', types: ['PROCESS'] },
    { to: '/lists/PROGRAM', label: '프로그램', types: ['PROGRAM'] },
  ] },
  { label: '연계', hint: '다른 시스템과 무엇을 주고받나', items: [{ to: '/lists/INTERFACE', label: '인터페이스', types: ['INTERFACE'] }] },
  { label: '테스트', hint: '어떻게 확인하나', items: [{ to: '/lists/UNIT_TEST', label: '단위테스트', types: ['UNIT_TEST'] }] },
]

/** B's menu under the top bar; the side menu stays beside the page as in A, folded and opened by the top bar's toggle. */
export function ShortNav({ hidden = [] }: { hidden?: string[] }) {
  const { pathname } = useLocation()
  const [open, setOpen] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const groups = B_DELIVERABLES
    .map((g) => ({ ...g, items: g.items.filter((i) => i.types.some((t) => !hidden.includes(t))) }))
    .filter((g) => g.items.length > 0)
  const here = groups.some((g) => g.items.some((i) => pathname.startsWith(i.to.replace('/logical', ''))))
  const close = () => setOpen(false)
  return (
    <nav className="bnav" aria-label="주 메뉴">
      <ul>
        <li><NavLink to="/" end><House />홈</NavLink></li>
      </ul>
      <ul aria-label="요구사항">
        <li className="bgroup" aria-hidden>요구사항</li>
        {B_REQS.filter((r) => !hidden.includes(r.type)).map(({ to, label, icon: Icon }) => (
          <li key={to}><NavLink to={to}><Icon />{label}</NavLink></li>
        ))}
      </ul>
      {groups.length > 0 && (
        <ul>
          <li>
            <button ref={button} type="button" className={here ? 'bmenu active' : 'bmenu'} aria-haspopup="menu" aria-expanded={open}
              onClick={() => setOpen(!open)}><Boxes />산출물<ChevronDown /></button>
          </li>
        </ul>
      )}
      <ul>
        <li><NavLink to="/status"><ChartColumn />현황</NavLink></li>
      </ul>
      {open && button.current && (
        <Popup label="산출물" role="menu" anchor={button.current} width={280} trigger={button.current} className="colmenu" onClose={close}>
          {groups.map((g, i) => (
            <Fragment key={g.label}>
              {i > 0 && <div className="msep" role="separator" />}
              <div className="mgroup" role="presentation">{g.label}<span className="mhint"> · {g.hint}</span></div>
              {g.items.map((it) => (
                <Link key={it.to} role="menuitem" className="mitem" to={it.to} onClick={close}><span>{it.label}</span></Link>
              ))}
            </Fragment>
          ))}
        </Popup>
      )}
    </nav>
  )
}

/** A menu entry: its mark and its name. */
function Entry({ to, icon: Icon, end, under, children }: {
  to: string
  icon: LucideIcon
  end?: boolean
  /** Also lit on the pages under this path (ERD's 물리 beside 논리). */
  under?: string
  children: string
}) {
  const { pathname } = useLocation()
  return (
    <li>
      <NavLink to={to} end={end} className={({ isActive }) => (isActive || (under && pathname.startsWith(under)) ? 'active' : '')}>
        <Icon />
        <span className="navlabel">{children}</span>
      </NavLink>
    </li>
  )
}

/** The top bar's first control, where Notion keeps it: tucks the left menu away, and shows it over the page on hover. */
export function SideToggle() {
  const { folded } = useSide()
  const Icon = folded ? PanelLeftOpen : PanelLeftClose
  const label = folded ? '메뉴 펼치기' : '메뉴 접기'
  return (
    <button type="button" className="sidetoggle" aria-label={label} title={label} aria-expanded={!folded} aria-controls="sidenav"
      onClick={toggleSide} onMouseEnter={() => peekSide(true)} onMouseLeave={() => peekSide(false)}>
      <Icon />
    </button>
  )
}

/** The menu's right edge: drag it, or step it with the arrow keys; a double click puts it back to 240px. */
function SideResize({ width }: { width: number }) {
  const [dragging, setDragging] = useState(false)
  const start = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    e.preventDefault()
    const el = e.currentTarget
    el.setPointerCapture?.(e.pointerId)
    const [x0, w0] = [e.clientX, width]
    setDragging(true)
    const move = (m: PointerEvent) => setSideWidth(w0 + m.clientX - x0)
    const end = () => {
      setDragging(false)
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', end)
      el.removeEventListener('pointercancel', end)
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', end)
    el.addEventListener('pointercancel', end)
  }
  return (
    <div className={dragging ? 'sideresize dragging' : 'sideresize'} role="separator" aria-orientation="vertical" aria-label="메뉴 너비"
      tabIndex={0} aria-valuemin={SIDE_MIN} aria-valuemax={SIDE_MAX} aria-valuenow={width} title="끌어서 메뉴 너비 바꾸기"
      onPointerDown={start} onDoubleClick={() => setSideWidth(SIDE_DEFAULT)}
      onKeyDown={(e) => {
        const step = e.key === 'ArrowLeft' ? -16 : e.key === 'ArrowRight' ? 16 : 0
        if (step === 0) return
        e.preventDefault()
        setSideWidth(width + step)
      }} />
  )
}

/** The lists by group, labelled from /api/meta, then the 관리 pages the user may open; a 현업's few lists first and the rest folded. */
export function SideNav({ role, capabilities = [], hidden = [], variantB = false }: {
  role: Role
  capabilities?: Capability[]
  hidden?: string[]
  /** B lists 화면 and 업무 규칙 under 요구사항, where its 명세 are written (ab/variant.ts). */
  variantB?: boolean
}) {
  const [meta, setMeta] = useState<Meta | null>(null)
  const { pathname } = useLocation()
  useEffect(() => {
    loadMeta().then(setMeta, () => {})
  }, [])
  const daily = DAILY[role]?.filter((c) => !hidden.includes(c))
  const admin = ADMIN_PAGES.filter((a) => capabilities.includes(a.needs))
  const { folded, width, peek } = useSide()
  const lists = <ListGroups meta={meta} skip={[...(daily ?? []), ...hidden]} admin={admin} asRequirement={variantB ? B_OWNERS : []} erd={!(hidden.includes('ENTITY') && hidden.includes('TABLE'))} />
  const inFolded = daily !== undefined && /^\/(lists|trace-matrix|erd|status|baselines|admin)\b/.test(pathname) && !daily.some((c) => pathname === `/lists/${c}`)
  let body: ReactNode = lists
  if (daily) {
    body = (
      <>
        <section>
          <ul>
            <Entry to="/" end icon={ListTodo}>내 할 일</Entry>
            {daily.map((code) => (
              <Entry key={code} to={`/lists/${code}`} icon={TYPE_ICONS[code] ?? ClipboardList}>{meta?.itemTypes.find((t) => t.code === code)?.label ?? ''}</Entry>
            ))}
          </ul>
        </section>
        <details className="sidemore" open={inFolded}>
          <summary title="더 보기"><Ellipsis /><span className="navlabel">더 보기</span></summary>
          {lists}
        </details>
      </>
    )
  }
  const cls = ['side', folded && 'folded', folded && peek && 'peek'].filter(Boolean).join(' ')
  return (
    <>
      {folded && <div className="sideedge" aria-hidden onMouseEnter={() => peekSide(true)} onMouseLeave={() => peekSide(false)} />}
      <nav id="sidenav" className={cls} aria-label="목록" style={{ '--side-w': `${width}px` } as CSSProperties}
        onMouseEnter={() => peekSide(true)} onMouseLeave={() => peekSide(false)}>
        <div className="sidescroll">{body}</div>
        {!folded && <SideResize width={width} />}
      </nav>
    </>
  )
}

/** erd: false when the project hides both lists an ERD draws (엔터티, 테이블). */
function ListGroups({ meta, skip, admin, erd, asRequirement }: {
  meta: Meta | null
  skip: string[]
  admin: typeof ADMIN_PAGES
  erd: boolean
  /** Lists shown under 요구사항 whatever their kind. */
  asRequirement: string[]
}) {
  const kindOf = (t: { code: string; kind: ItemKind }): ItemKind => (asRequirement.includes(t.code) ? 'REQUIREMENT' : t.kind)
  return (
    <>
      {LIST_GROUPS.map((g) => (
        <section key={g.kind}>
          <h3>{g.title}</h3>
          <ul>
            {meta?.itemTypes.filter((t) => kindOf(t) === g.kind && !skip.includes(t.code)).map((t) => (
              <Entry key={t.code} to={`/lists/${t.code}`} icon={TYPE_ICONS[t.code] ?? ClipboardList}>{t.label}</Entry>
            ))}
            {g.kind === 'REQUIREMENT' && <Entry to="/trace-matrix" icon={Waypoints}>요구사항추적표</Entry>}
            {g.kind === 'DELIVERABLE' && erd && <Entry to="/erd/logical" under="/erd/" icon={Network}>ERD</Entry>}
          </ul>
        </section>
      ))}
      <section>
        <h3>보고</h3>
        <ul>
          <Entry to="/status" icon={ChartColumn}>현황</Entry>
        </ul>
      </section>
      <section>
        <h3>합의</h3>
        <ul>
          <Entry to="/baselines" icon={Milestone}>기준선</Entry>
        </ul>
      </section>
      {admin.length > 0 && (
        <section>
          <h3>관리</h3>
          <ul>
            {admin.map((a) => <Entry key={a.to} to={a.to} icon={a.icon}>{a.label}</Entry>)}
          </ul>
        </section>
      )}
    </>
  )
}

function Shell() {
  const { user, logout } = useAuth()
  const { project, bizList, bizId, setBiz } = useBiz()
  usePageViews()
  useOsNotify(project?.id, useSync())
  useRouteTitle(useLocation().pathname)
  if (!user) return null
  const short = user.uiVariant === 'B'

  return (
    <div className="app">
      <a className="skip" href="#main" onClick={(e) => {
        e.preventDefault()
        document.getElementById('main')?.focus()
      }}>본문으로 건너뛰기</a>
      <header className="top">
        <div className="brand">
          <SideToggle />
          <Link to="/" className="homelink">
            <img src="/brand/kiwoom-symbol.svg" alt="" width={18} height={22} />
            <span className="appname">요구사항 관리</span>
          </Link>
          <select className="sel" aria-label="업무" value={bizId ?? ''}
            onChange={(e) => setBiz(e.target.value === '' ? null : Number(e.target.value))}>
            <option value="">전체</option>
            {bizList.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        </div>
        <SearchBox projectId={project?.id} />
        <div className="grow" />
        <UserMenu name={user.displayName} role={user.roleLabel} projectId={project?.id} onLogout={() => void logout()} />
      </header>
      {short && <ShortNav hidden={project?.hiddenTypes} />}
      {user.role === 'ADMIN' && <OpsBanner />}
      <div className="appbody">
        <SideNav role={user.role} capabilities={user.capabilities} hidden={project?.hiddenTypes} variantB={short} />
        <main id="main" tabIndex={-1}>
          <Outlet />
        </main>
      </div>
    </div>
  )
}
