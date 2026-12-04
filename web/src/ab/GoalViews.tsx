import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { api, ApiError } from '../api/http'
import type { BatchResult } from '../api/types'
import { useAuth } from '../auth/AuthContext'
import { useBiz } from '../biz/BizContext'
import { pathLabel } from '../biz/tree'
import { canCreate } from '../permissions'
import { ErrorNote, Loading } from '../ui/State'
import { ownerApi, type GoalCard, type GoalPageData } from './api'

export type GoalView = 'card' | 'grid' | 'outline'

const VIEWS: [GoalView, string][] = [['card', '카드'], ['grid', '표'], ['outline', '개요']]
const KEY = 'req.goalView'

const errorText = (e: unknown) => (e instanceof ApiError ? e.message : '요청을 처리하지 못했습니다. 잠시 뒤 다시 해 보세요.')
const pct = (n: number, of: number) => (of === 0 ? 0 : Math.round((n * 100) / of))

function stored(): GoalView {
  try {
    const v = localStorage.getItem(KEY)
    return v === 'grid' || v === 'outline' ? v : 'card'
  } catch {
    return 'card'
  }
}

/**
 * The RFP 요구사항 list in three views, cards first: cards with how far each one's 명세 are confirmed, the grid every list
 * has (`grid` draws it, with the switch for its header), and an outline whose rows open on their 명세. The view picked is
 * remembered in this browser.
 */
export function GoalViews({ grid }: { grid: (views: ReactNode) => ReactNode }) {
  const [view, setView] = useState<GoalView>(stored)
  const pick = (v: GoalView) => {
    setView(v)
    try {
      localStorage.setItem(KEY, v)
    } catch {
      // the pick lasts for this page only
    }
  }
  const switcher = (
    <div className="tgroup seg" role="group" aria-label="RFP 요구사항 보기">
      {VIEWS.map(([v, label]) => <button key={v} type="button" className="btn" aria-pressed={view === v} onClick={() => pick(v)}>{label}</button>)}
    </div>
  )
  if (view === 'grid') return grid(switcher)
  return <GoalBoard view={view} switcher={switcher} />
}

function GoalBoard({ view, switcher }: { view: 'card' | 'outline'; switcher: ReactNode }) {
  const { user } = useAuth()
  const { project } = useBiz()
  const projectId = project?.id
  const [goals, setGoals] = useState<GoalCard[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const load = useCallback(() => {
    if (projectId === undefined) return
    ownerApi.goals(projectId).then((g) => {
      setGoals(g)
      setError(null)
    }, (e) => setError(errorText(e)))
  }, [projectId])
  useEffect(load, [load])

  return (
    <section className="page goallist" aria-labelledby="goals-title">
      <header className="listhead">
        <h2 id="goals-title">RFP 요구사항</h2>
        {goals && <span className="meta">{goals.length}건</span>}
        {switcher}
        <div className="grow" />
        {projectId !== undefined && user && canCreate(user, 'GOAL', null) && <AddGoal projectId={projectId} onAdded={load} />}
      </header>
      {error ? <ErrorNote>{error}</ErrorNote> : !goals || projectId === undefined ? <Loading /> : goals.length === 0 ? (
        <p className="meta">RFP 요구사항이 없습니다.</p>
      ) : view === 'card' ? (
        <ul className="gcards" aria-label="RFP 요구사항">
          {goals.map((g) => (
            <li key={g.id}>
              <Link to={`/items/${g.id}`} className="gcard">
                <span className="gctop"><span className="gdname">{g.name || g.code}</span>{g.status && <span className="tstatus">{g.status}</span>}</span>
                <span className="meta">{g.code}{g.owners.length > 0 && ` · 담당 ${owners(g.owners)}`}</span>
                <span className="gbar" role="img" aria-label={`명세 확인 ${pct(g.confirmed, g.specs)}%`}>
                  <span style={{ width: `${pct(g.confirmed, g.specs)}%` }} />
                </span>
                <span className="meta">명세 확인 {pct(g.confirmed, g.specs)}%</span>
                <span>명세 {g.specs} · 요청 {g.requests} · IT 요건 {g.its} · 기획서 {g.decks}</span>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <ul className="goutline" aria-label="RFP 요구사항">
          {goals.map((g) => <OutlineRow key={g.id} projectId={projectId} goal={g} />)}
        </ul>
      )}
    </section>
  )
}

const owners = (names: string[]) => (names.length > 1 ? `${names[0]} 외 ${names.length - 1}` : names[0])

/** One RFP 요구사항 of the outline: its counts, and its 명세 once opened. */
function OutlineRow({ projectId, goal }: { projectId: number; goal: GoalCard }) {
  const { bizList } = useBiz()
  const [open, setOpen] = useState(false)
  const [page, setPage] = useState<GoalPageData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const toggle = () => {
    setOpen(!open)
    if (!open && !page) ownerApi.goal(projectId, goal.id).then(setPage, (e) => setError(errorText(e)))
  }
  return (
    <li>
      <div className="gorow">
        <button type="button" className="btn ghost sm" aria-expanded={open} aria-label={open ? '접기' : '펴기'} onClick={toggle}>{open ? '▾' : '▸'}</button>
        <Link to={`/items/${goal.id}`} className="gdname">{goal.name || goal.code}</Link>
        {goal.status && <span className="tstatus">{goal.status}</span>}
        <span className="meta">명세 {goal.specs} · 확인 {pct(goal.confirmed, goal.specs)}% · 요청 {goal.requests} · 기획서 {goal.decks}</span>
      </div>
      {open && (error ? <ErrorNote>{error}</ErrorNote> : !page ? <Loading /> : page.specs.length === 0 ? <p className="meta goin">명세가 없습니다.</p> : (
        <ul className="goin srows">
          {page.specs.map((s) => (
            <li key={s.id}>
              <Link to={`/items/${s.id}`} className="srow"><span className="tcode">{s.code}</span><span className="sname">{s.name}</span></Link>
              {s.bizId != null && <span className="meta">{pathLabel(bizList, s.bizId)}</span>}
              <span className="tstatus">{s.status}</span>
            </li>
          ))}
        </ul>
      ))}
    </li>
  )
}

/** 새 RFP 요구사항: one made by its name. */
function AddGoal({ projectId, onAdded }: { projectId: number; onAdded: () => void }) {
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const add = async () => {
    const n = name.trim()
    if (!n || busy) return
    setBusy(true)
    setError(null)
    try {
      const r = await api.post<BatchResult>(`/api/projects/${projectId}/batch`, { creates: [{ type: 'GOAL', values: { name: n } }] })
      if (r.createdIds[0] == null) {
        setError(r.rejected[0]?.message ?? 'RFP 요구사항을 만들지 못했습니다. 잠시 뒤 다시 해 보세요.')
        return
      }
      setName('')
      onAdded()
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <form className="oadd" onSubmit={(e) => {
      e.preventDefault()
      void add()
    }}>
      <input className="inp" aria-label="새 RFP 요구사항 이름" placeholder="새 RFP 요구사항 이름" value={name} onChange={(e) => setName(e.target.value)} />
      <button type="submit" className="btn sm" disabled={busy || name.trim() === ''}>{busy ? '추가하는 중…' : '추가'}</button>
      {error && <span className="ierr" role="alert">{error}</span>}
    </form>
  )
}
