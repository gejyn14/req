import { Fragment, useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react'
import {
  Activity, AppWindow, Box, ChartColumn, ChevronDown, ClipboardList, FileCode, Flag,
  FlaskConical, FolderCog, FolderTree, House, List, LayoutTemplate, MessageCircle, MessageSquareText, Milestone, MonitorCog,
  Network, PanelLeftClose, PanelLeftOpen, Plug, Presentation, Scale, Table, Users, Waypoints, Workflow, type LucideIcon,
} from 'lucide-react'
import { Link, Navigate, NavLink, Outlet, useLocation } from 'react-router'
import '../ab/ab.css'
import { usePageViews } from '../ab/pageViews'
import type { Capability } from '../api/types'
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

/** Top bar (brand, search, user menu) and the left list menu around every signed-in page; lists choose their 업무 on the left. */
export function AppShell() {
  const { user } = useAuth()
  const location = useLocation()

  if (user === undefined) return null
  if (user === null) return <Navigate to={loginPath(location.pathname + location.search + location.hash)} replace />
  if (user.mustChangePassword && location.pathname !== '/password') return <Navigate to="/password" replace />
  // Until the forced change is done every other API answers 403, so nothing else loads (or opens the socket) yet.
  if (user.mustChangePassword) return <Outlet />

  return (
    <BizProvider own={user.bizIds} userId={user.id}>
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

interface MenuItem {
  to: string
  label: string
  icon: LucideIcon
  /** The lists it shows; left out when the project hides them all. None: always shown. */
  types?: string[]
}
interface MenuGroup {
  label: string
  hint?: string
  items: MenuItem[]
}

/** The two ways in: the RFP 요구사항 that change the 원장, and the 업무 whose 원장 is written down. */
const ENTRANCES: MenuItem[] = [
  { to: '/lists/GOAL', label: 'RFP 요구사항', icon: Flag, types: ['GOAL'] },
  { to: '/biz', label: '업무', icon: FolderTree },
]

/** 목록: every list by type, for finding, editing many at once and 엑셀. 요구사항 in the first column, 산출물 in the second. */
const LISTS: MenuGroup[][] = [
  [
    { label: '요구사항', items: [
      { to: '/lists/BIZ_REQ', label: '요청', icon: MessageSquareText, types: ['BIZ_REQ'] },
      { to: '/lists/BA_REQ', label: '명세', icon: ClipboardList, types: ['BA_REQ'] },
      { to: '/lists/IT_REQ', label: 'IT 요건', icon: MonitorCog, types: ['IT_REQ'] },
    ] },
    { label: '화면과 규칙', hint: '명세를 적는 곳', items: [
      { to: '/lists/SCREEN', label: '화면', icon: AppWindow, types: ['SCREEN'] },
      { to: '/lists/RULE', label: '업무 규칙', icon: Scale, types: ['RULE'] },
    ] },
    { label: '자료', items: [{ to: '/decks', label: '기획서', icon: Presentation }] },
  ],
  [
    { label: '데이터', hint: '무엇을 저장하나', items: [
      { to: '/lists/ENTITY', label: '엔터티', icon: Box, types: ['ENTITY'] },
      { to: '/lists/TABLE', label: '테이블', icon: Table, types: ['TABLE'] },
      { to: '/erd/logical', label: 'ERD', icon: Network, types: ['ENTITY', 'TABLE'] },
    ] },
    { label: '처리', hint: '어떻게 처리하나', items: [
      { to: '/lists/PROCESS', label: '프로세스명세서', icon: Workflow, types: ['PROCESS'] },
      { to: '/lists/PROGRAM', label: '프로그램', icon: FileCode, types: ['PROGRAM'] },
    ] },
    { label: '연계', hint: '다른 시스템과 무엇을 주고받나', items: [{ to: '/lists/INTERFACE', label: '인터페이스', icon: Plug, types: ['INTERFACE'] }] },
    { label: '테스트', hint: '어떻게 확인하나', items: [{ to: '/lists/UNIT_TEST', label: '단위테스트', icon: FlaskConical, types: ['UNIT_TEST'] }] },
  ],
]

const REPORTS: MenuItem[] = [
  { to: '/status', label: '현황', icon: ChartColumn },
  { to: '/trace-matrix', label: '요구사항추적표', icon: Waypoints },
  { to: '/baselines', label: '기준선', icon: Milestone },
]

const shownItems = (items: MenuItem[], hidden: string[]) => items.filter((i) => !i.types || i.types.some((t) => !hidden.includes(t)))
const shownGroups = (groups: MenuGroup[], hidden: string[]) =>
  groups.map((g) => ({ ...g, items: shownItems(g.items, hidden) })).filter((g) => g.items.length > 0)
/** ERD's 논리 and 물리 share one entry. */
const under = (to: string) => to.replace('/logical', '/')

/** The menu under the top bar: 홈, the two ways in, then 목록, 보고 and 관리 as menus. The side menu holds the same. */
export function ShortNav({ hidden = [], capabilities = [] }: { hidden?: string[]; capabilities?: Capability[] }) {
  const columns = LISTS.map((c) => shownGroups(c, hidden)).filter((c) => c.length > 0)
  const admin = ADMIN_PAGES.filter((a) => capabilities.includes(a.needs))
  return (
    <nav className="bnav" aria-label="주 메뉴">
      <ul>
        <li><NavLink to="/" end><House />홈</NavLink></li>
        {shownItems(ENTRANCES, hidden).map(({ to, label, icon: Icon }) => <li key={to}><NavLink to={to}><Icon />{label}</NavLink></li>)}
      </ul>
      <ul>
        {columns.length > 0 && <li><MenuButton label="목록" icon={List} columns={columns} /></li>}
        <li><MenuButton label="보고" icon={ChartColumn} columns={[[{ label: '보고', items: REPORTS }]]} /></li>
        {admin.length === 1 ? <li><NavLink to={admin[0].to}><FolderCog />관리</NavLink></li>
          : admin.length > 1 && <li><MenuButton label="관리" icon={FolderCog} columns={[[{ label: '관리', items: admin }]]} /></li>}
      </ul>
    </nav>
  )
}

/** A top menu that opens its groups, lit while one of its pages is open. A one-group menu shows no group caption. */
function MenuButton({ label, icon: Icon, columns }: { label: string; icon: LucideIcon; columns: MenuGroup[][] }) {
  const { pathname } = useLocation()
  const [open, setOpen] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const here = columns.some((c) => c.some((g) => g.items.some((i) => pathname.startsWith(under(i.to)))))
  const close = () => setOpen(false)
  const single = columns.length === 1 && columns[0].length === 1
  return (
    <>
      <button ref={button} type="button" className={here ? 'bmenu active' : 'bmenu'} aria-haspopup="menu" aria-expanded={open}
        onClick={() => setOpen(!open)}><Icon />{label}<ChevronDown /></button>
      {open && button.current && (
        <Popup label={label} role="menu" anchor={button.current} width={columns.length > 1 ? 480 : 220} trigger={button.current}
          className="colmenu bmenupop" onClose={close}>
          <div className="bcols">
            {columns.map((groups, c) => (
              <div key={c} role="presentation">
                {groups.map((g, i) => (
                  <Fragment key={g.label}>
                    {i > 0 && <div className="msep" role="separator" />}
                    {!single && <div className="mgroup" role="presentation">{g.label}{g.hint && <span className="mhint"> · {g.hint}</span>}</div>}
                    {g.items.map((it) => (
                      <Link key={it.to} role="menuitem" className="mitem" to={it.to} onClick={close}><span>{it.label}</span></Link>
                    ))}
                  </Fragment>
                ))}
              </div>
            ))}
          </div>
        </Popup>
      )}
    </>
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

/** The lists by group, labelled from /api/meta, then the 관리 pages the user may open. Every role sees them all. */
export function SideNav({ capabilities = [], hidden = [], variantB = false }: {
  capabilities?: Capability[]
  hidden?: string[]
  /** The menu under the top bar, beside the page (ab/variant.ts). */
  variantB?: boolean
}) {
  const [meta, setMeta] = useState<Meta | null>(null)
  useEffect(() => {
    loadMeta().then(setMeta, () => {})
  }, [])
  const admin = ADMIN_PAGES.filter((a) => capabilities.includes(a.needs))
  const { folded, width, peek } = useSide()
  const body = variantB ? <MenuGroups hidden={hidden} admin={admin} />
    : <ListGroups meta={meta} skip={hidden} admin={admin} erd={!(hidden.includes('ENTITY') && hidden.includes('TABLE'))} />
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

/** ShortNav's menu down the side: the two ways in, 요구사항 and 산출물 by group, 보고 and 관리. */
function MenuGroups({ hidden, admin }: { hidden: string[]; admin: typeof ADMIN_PAGES }) {
  const sections: { title?: string; items: MenuItem[] }[] = [
    { items: shownItems(ENTRANCES, hidden) },
    ...LISTS.map((c, i) => ({ title: i === 0 ? '요구사항' : '산출물', items: shownGroups(c, hidden).flatMap((g) => g.items) })),
    { title: '보고', items: REPORTS },
    { title: '관리', items: admin },
  ]
  return (
    <>
      {sections.filter((s) => s.items.length > 0).map((s, i) => (
        <section key={s.title ?? i} aria-label={s.title}>
          {s.title && <h3>{s.title}</h3>}
          <ul>
            {s.items.map((it) => <Entry key={it.to} to={it.to} icon={it.icon} under={it.to.endsWith('/logical') ? under(it.to) : undefined}>{it.label}</Entry>)}
          </ul>
        </section>
      ))}
    </>
  )
}

/** erd: false when the project hides both lists an ERD draws (엔터티, 테이블). */
function ListGroups({ meta, skip, admin, erd }: {
  meta: Meta | null
  skip: string[]
  admin: typeof ADMIN_PAGES
  erd: boolean
}) {
  return (
    <>
      {LIST_GROUPS.map((g) => (
        <section key={g.kind}>
          <h3>{g.title}</h3>
          <ul>
            {meta?.itemTypes.filter((t) => t.kind === g.kind && !skip.includes(t.code)).map((t) => (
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
  const { project } = useBiz()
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
        </div>
        <SearchBox projectId={project?.id} />
        <div className="grow" />
        <UserMenu name={user.displayName} role={user.roleLabel} projectId={project?.id} onLogout={() => void logout()} />
      </header>
      {short && <ShortNav hidden={project?.hiddenTypes} capabilities={user.capabilities} />}
      {user.role === 'ADMIN' && <OpsBanner />}
      <div className="appbody">
        <SideNav capabilities={user.capabilities} hidden={project?.hiddenTypes} variantB={short} />
        <main id="main" tabIndex={-1}>
          <Outlet />
        </main>
      </div>
    </div>
  )
}
