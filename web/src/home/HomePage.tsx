import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Link, Navigate, useNavigate } from 'react-router'
import { useVariant } from '../ab/useVariant'
import { api, ApiError } from '../api/http'
import type { ItemLabel, Role } from '../api/types'
import { useAuth } from '../auth/AuthContext'
import { useBiz, type BizPick } from '../biz/BizContext'
import { BizTreePicker, pickIds } from '../biz/BizTree'
import { WriteButton } from '../compose/WriteButton'
import { AskLink, ProgressLine } from '../flow/ProgressLine'
import { listLink } from '../grid/listLink'
import { useHashTarget } from '../hashTarget'
import { RecheckGroups } from '../inbox/RecheckGroups'
import type { InboxSocket } from '../inbox/useUnread'
import { loadMeta, type Meta } from '../meta'
import { OsNotifyToggle } from '../notify/osNotify'
import { SearchBox } from '../search/SearchBox'
import { useSync } from '../sync/SyncContext'
import { seoulText } from '../time'
import { ErrorNote, Loading } from '../ui/State'
import { GuideCard } from './GuideCard'
import { reloadGate } from './reloadGate'
import { homeApi, sectionAnchor, type Home, type HomeGroup, type HomeRow, type HomeSection, type SectionKey } from './api'

/**
 * How each section reads: its title, the one line it collapses to when empty, where 더 보기 leads, where a count by
 * type or status leads, the verb after a row's `by` (김민준 요청), and whether a row shows its status (only where the
 * section's rows differ in it).
 */
interface SectionSpec {
  title: string
  empty: string
  more?: string
  groupLink?: (g: HomeGroup) => string
  by?: string
  status?: true
  /** A 작성중 row has 작성 계속, to the composer. */
  resume?: true
  /** Its rows carry their 진행 줄; all of them come, the first ten show until 모두 보기. */
  progress?: true
  /** Where a row leads, when not to the item. */
  open?: (r: HomeRow) => string
}

/** A developer's 내 담당 항목 row opens 개발 명세: what they build from, on one page. */
const specLink = (r: HomeRow) => `/items/${r.item.id}/spec`

/** A 답할 댓글 row opens its thread, where the bell's note of it would. */
const threadLink = (r: HomeRow) =>
  r.document ? `/items/${r.item.id}?tab=document&thread=${r.thread}` : `/items/${r.item.id}?tab=comments`

const SECTIONS: Record<SectionKey, SectionSpec> = {
  FEEDBACK: { title: '새 의견', empty: '새 의견 없음' },
  CONFIRM: { title: '확인 대기', empty: '확인 대기 없음', more: '/?inbox=confirm', by: '요청' },
  TO_ANSWER: { title: '답할 댓글', empty: '답할 댓글 없음', open: threadLink },
  REJECTED: { title: '반려된 내 요구사항', empty: '반려된 요구사항 없음', more: listLink('BIZ_REQ', { mine: true, status: '반려' }), by: '반려' },
  MY_REQS: {
    title: '내 요구사항 진행', empty: '작성한 요구사항 없음', groupLink: (g) => listLink(g.type, { mine: true, status: g.status }), status: true, resume: true,
    progress: true,
  },
  TO_ANALYZE: { title: '분석 대기', empty: '분석 대기 없음', more: listLink('BIZ_REQ', { status: '제출' }), by: '제출' },
  REVISION: { title: '보완요청 받음', empty: '보완요청 없음', more: listLink('BA_REQ', { mine: true, status: '보완요청' }), by: '보완요청' },
  MY_REQUESTS: { title: '내 확인요청', empty: '진행 중인 확인요청 없음', more: listLink('BA_REQ', { mine: true, status: '확인요청' }) },
  RECHECK: { title: '영향확인 대기', empty: '영향확인 대기 없음', more: '/?inbox=recheck' },
  MY_ITEMS: { title: '내 담당 항목', empty: '담당 항목 없음', groupLink: (g) => listLink(g.type, { mine: true }), by: '지정', status: true },
  UNDOCUMENTED: { title: '필수 칸 빈 항목', empty: '필수 칸 빈 항목 없음', groupLink: (g) => listLink(g.type, { mine: true }), status: true },
  RECENT: { title: '최근 본 항목', empty: '최근 본 항목 없음', status: true },
  REQ_TOTALS: { title: '요구사항 현황', empty: '요구사항 없음', groupLink: (g) => listLink(g.type, { status: g.status }) },
}

/** B's titles of the sections that name the two requirement types. */
const B_TITLES: Partial<Record<SectionKey, string>> = {
  REJECTED: '반려된 내 요청', MY_REQS: '내 요청 진행', REVISION: '보완요청 받은 명세', MY_REQUESTS: '내 확인요청', REQ_TOTALS: '요청과 명세 현황',
}

/** A section's title as the variant says it. */
const titleOf = (key: SectionKey, b: boolean) => (b && B_TITLES[key]) || SECTIONS[key].title

/** Where a role's day starts when not at 내 할 일: a PM's at 현황 (F46). */
const LANDING: Partial<Record<Role, string>> = { PM: '/status' }

/** `/`: 내 할 일 of the signed-in user in the current project, or the role's own first screen. */
export function HomePage() {
  const { user } = useAuth()
  const { project, bizList, own } = useBiz()
  const socket = useSync()
  const b = useVariant() === 'B'
  // The page's own 업무: the user's own until they pick another here.
  const [pick, setPick] = useState<BizPick | undefined>(undefined)
  const chosen: BizPick = pick !== undefined ? pick : own.length === 0 ? null : own.length === 1 ? own[0] : 'mine'
  const biz = pickIds(chosen, own)
  const picker = bizList.length > 0 ? <BizTreePicker value={chosen} onChange={setPick} /> : null
  const landing = user ? LANDING[user.role] : undefined
  if (landing) return <Navigate to={landing} replace />
  if (b) {
    // B starts at the search: a 화면 by its number or name, a 요청, a 명세. A 현업 writes a 요청 from here.
    return (
      <>
        <div className="bhero">
          <SearchBox projectId={project?.id} label="화면과 요구사항 검색" shortcut={false} placeholder="화면 번호, 이름, 요청, 명세 검색" />
          {user?.role === 'BUSINESS' && <WriteButton className="lg" />}
        </div>
        <HomeView projectId={project?.id} socket={socket} write={user?.role === 'BUSINESS' ? undefined : <WriteButton />} biz={biz} picker={picker} />
      </>
    )
  }
  return <HomeView projectId={project?.id} socket={socket} write={<WriteButton />} biz={biz} picker={picker} />
}

/**
 * The sections of the user's role, read again after bell pushes of the project (something changed for the user: the
 * bell's count changed) and when the tab comes back into view, at most once per 2 s (reloadGate).
 */
export function HomeView({ projectId, socket, write, biz, picker }: {
  projectId: number | undefined
  socket: InboxSocket | null
  write?: ReactNode
  /** The 업무 picked on the page, each with those under it; none for the user's own. */
  biz?: readonly number[]
  picker?: ReactNode
}) {
  const navigate = useNavigate()
  const b = useVariant() === 'B'
  const [home, setHome] = useState<Home | null>(null)
  const [meta, setMeta] = useState<Meta | null>(null)
  const [error, setError] = useState<string | null>(null)
  // Closed here: a reading of the home that started before the server heard of it does not bring it back.
  const [guideClosed, setGuideClosed] = useState(false)
  const bizKey = (biz ?? []).join(',')

  const load = useCallback(() => {
    if (projectId === undefined) return
    homeApi.home(projectId, bizKey ? bizKey.split(',').map(Number) : []).then((h) => {
      setHome(h)
      setError(null)
    }, (e) => setError(e instanceof ApiError ? e.message : '내 할 일을 불러오지 못했습니다. 새로 고쳐 보세요.'))
  }, [projectId, bizKey])
  useEffect(() => {
    loadMeta().then(setMeta, () => {})
  }, [])
  useEffect(load, [load])
  useEffect(() => {
    const gate = reloadGate(load)
    const off = socket && projectId !== undefined ? socket.on('inbox', (m) => m.project === projectId && gate.push()) : undefined
    const onShow = () => document.visibilityState === 'visible' && gate.visible()
    document.addEventListener('visibilitychange', onShow)
    return () => {
      off?.()
      document.removeEventListener('visibilitychange', onShow)
      gate.stop()
    }
  }, [socket, projectId, load])

  useHashTarget(home !== null)

  const ack = (sourceId: number) => {
    api.post(`/api/impact/sources/${sourceId}/ack`).then(load, (e) => setError(e instanceof ApiError ? e.message : '확인하지 못했습니다. 잠시 뒤 다시 해 보세요.'))
  }
  const typeLabel = (type: string) => meta?.itemTypes.find((t) => t.code === type)?.label ?? type

  // The sections with nothing to do are one line, not a box each: what is left is the to-do list.
  const shown = home?.sections.filter((s) => s.count > 0 || s.key === 'FEEDBACK') ?? []
  const empty = home?.sections.filter((s) => s.count === 0 && s.key !== 'FEEDBACK') ?? []
  return (
    <div className="home">
      <div className="homehead">
        <h2>내 할 일</h2>
        {write}
        <div className="grow" />
        {picker}
        <OsNotifyToggle />
      </div>
      {error && <ErrorNote>{error}</ErrorNote>}
      {home?.guide && !guideClosed && <GuideCard role={home.role} onClose={() => setGuideClosed(true)} />}
      {home === null ? <Loading /> : (
        <div className="hsections">
          {shown.map((s) => (
            <Section key={s.key} s={s} projectId={projectId} role={home.role} typeLabel={typeLabel} onOpen={(i, tab) => navigate(`/items/${i.id}${tab ? `?tab=${tab}` : ''}`)}
              onAck={ack} onSame={load} />
          ))}
          {empty.length > 0 && (
            <section className="hsec hline" aria-label="할 일 없는 칸">
              <p className="meta">없음: {empty.map((s) => titleOf(s.key, b)).join(' · ')}</p>
            </section>
          )}
        </div>
      )}
    </div>
  )
}

function Section({ s, projectId, role, typeLabel, onOpen, onAck, onSame }: {
  s: HomeSection
  projectId: number | undefined
  role: Role
  typeLabel: (type: string) => string
  onOpen: (item: ItemLabel, tab?: 'history') => void
  onAck: (sourceId: number) => void
  onSame: () => void
}) {
  const b = useVariant() === 'B'
  const base = role === 'DEV' && s.key === 'MY_ITEMS' ? { ...SECTIONS.MY_ITEMS, open: specLink } : SECTIONS[s.key]
  const spec = { ...base, title: titleOf(s.key, b) }
  const [all, setAll] = useState(false)
  // 내 요구사항 진행 past the home's first page: the next pages, as 더 보기 reads them
  const [more, setMore] = useState<HomeRow[]>([])
  const [loading, setLoading] = useState(false)
  useEffect(() => setMore([]), [s])
  const rows = more.length ? [...s.rows, ...more] : s.rows
  const list = useRef<HTMLUListElement>(null)
  const focusAt = useRef<number | null>(null)
  // 모두 보기 and 더 보기 go away when pressed: the focus moves on to the first row they showed.
  useEffect(() => {
    if (all) list.current?.querySelectorAll<HTMLAnchorElement>('a.hrow')[FIRST]?.focus()
  }, [all])
  useEffect(() => {
    if (focusAt.current === null) return
    list.current?.querySelectorAll<HTMLAnchorElement>('a.hrow')[focusAt.current]?.focus()
    focusAt.current = null
  }, [more])
  const readMore = () => {
    if (projectId === undefined) return
    setLoading(true)
    homeApi.myRequirements(projectId, rows.length).then((r) => {
      focusAt.current = rows.length
      setMore((m) => [...m, ...r.rows])
    }).finally(() => setLoading(false))
  }
  if (s.key === 'FEEDBACK') {
    return (
      <section id={sectionAnchor(s.key)} className="hsec hline" aria-label={spec.title}>
        <p>
          <Link to="/status">현황</Link> · <Link to="/status/weekly">주간 보고</Link> · 새 의견 <b>{s.count}</b>건 · <Link to="/admin/feedback">의견</Link>
          {' · '}<Link to="/admin/usage">사용 현황</Link>
        </p>
      </section>
    )
  }
  if (s.count === 0) {
    return <section id={sectionAnchor(s.key)} className="hsec hline" aria-label={spec.title}><p className="meta">{spec.empty}</p></section>
  }
  const types = new Set(s.groups.map((g) => g.type)).size
  const groupText = (g: HomeGroup) => (g.status === null ? typeLabel(g.type) : types > 1 ? `${typeLabel(g.type)} ${g.status}` : g.status)
  return (
    <section id={sectionAnchor(s.key)} className="hsec" aria-label={spec.title}>
      <header className="hsechead">
        <h3>{spec.title} <span className="hcount">{s.count}</span></h3>
        <div className="grow" />
        {spec.more && <Link className="btn ghost sm" to={spec.more}>더 보기</Link>}
      </header>
      {s.groups.length > 0 && (
        <ul className="hgroups">
          {s.groups.map((g) => (
            <li key={`${g.type}:${g.status ?? ''}`}>
              {spec.groupLink ? <Link to={spec.groupLink(g)}>{groupText(g)} <b>{g.count}</b></Link> : <>{groupText(g)} <b>{g.count}</b></>}
            </li>
          ))}
        </ul>
      )}
      {s.recheck.length > 0 && <RecheckGroups groups={s.recheck} onOpen={onOpen} onAck={onAck} onSame={onSame} />}
      {rows.length > 0 && (
        <ul className="hrows" ref={list}>
          {(all || !spec.progress ? rows : rows.slice(0, FIRST)).map((r) => <RowLine key={`${r.mark ?? ''}${r.item.id}`} r={r} spec={spec} />)}
        </ul>
      )}
      {spec.progress && !all && rows.length > FIRST && (
        <button type="button" className="btn ghost sm" onClick={() => setAll(true)}>모두 보기 ({s.count})</button>
      )}
      {spec.progress && all && rows.length < s.count && (
        <button type="button" className="btn ghost sm" disabled={loading} onClick={readMore}>{Math.min(PAGE, s.count - rows.length)}건 더 보기</button>
      )}
    </section>
  )
}

/** The rows a section with 진행 줄s shows before 모두 보기. */
const FIRST = 10
/** 내 요구사항 진행 rows one read brings (req.home.HomeService.PAGE). */
const PAGE = 500

function RowLine({ r, spec }: { r: HomeRow; spec: SectionSpec }) {
  const by = r.by && (spec.by ? `${r.by.name} ${spec.by}` : r.by.name)
  // A 진행 줄 says when things happened itself.
  const meta = [by, !r.progress && r.at && seoulText(r.at)].filter(Boolean).join(' · ')
  return (
    <li>
      <Link to={spec.open ? spec.open(r) : `/items/${r.item.id}`} className="hrow"><span className="tcode">{r.item.code}</span> {r.item.name}</Link>
      {r.mark === 'NEW' && <span className="pill hnew">새로 지정</span>}
      {r.mark === 'PINNED' && <span className="pill">고정</span>}
      {spec.status && r.status && <span className="tstatus" aria-label="상태">{r.status}</span>}
      {spec.resume && r.status === '작성중' && <Link className="btn ghost sm" to={`/write/${r.item.id}`}>작성 계속</Link>}
      {meta && <span className="nmeta">{meta}</span>}
      {r.note && <span className="hnote">{r.note}</span>}
      {r.progress && <ProgressLine className="hnote" progress={r.progress} person={(p) => <AskLink itemId={r.item.id} person={p} />} />}
    </li>
  )
}
