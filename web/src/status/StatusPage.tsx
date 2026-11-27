import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { ApiError } from '../api/http'
import { useBiz } from '../biz/BizContext'
import { listLink } from '../grid/listLink'
import { loadSystems, systemsShown, type SystemRef } from '../lookups'
import { loadMeta, type Meta } from '../meta'
import { seoulText } from '../time'
import { statusApi, type StatusView } from './api'
import { BizPicker } from './BizPicker'
import {
  confirmRate, gapCounts, gapLink, notApplicableCount, notApplicableLink, number, percent, readStatusFilter, rowBiz, shortDay, statusColumns,
  statusCounts, statusLink, WEEK_CHOICES, weeklyLink, writeStatusFilter, type Row, type StatusFilter,
} from './model'
import './status.css'

const rowName = (row: Row) => (row === 'total' ? '합계' : row.name)
const NEW_WITHOUT_REQ = 'NEW_WITHOUT_REQ'

/**
 * `/status`: the 현황 of the chosen 업무 and 현행 시스템, for every role. 요구사항 by status, the 추적표's 누락 점검 lists by
 * type, and the weekly trend; every count opens the list it counts (내 것만 off, the filter in the list's address).
 */
export function StatusPage() {
  const { project, bizList } = useBiz()
  const [params, setParams] = useSearchParams()
  const filter = readStatusFilter(params)
  const key = writeStatusFilter(new URLSearchParams(), filter).toString()
  const [view, setView] = useState<StatusView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [tick, setTick] = useState(0)
  const [meta, setMeta] = useState<Meta | null>(null)
  const [systems, setSystems] = useState<SystemRef[]>([])
  const projectId = project?.id

  useEffect(() => {
    loadMeta().then(setMeta, () => {})
  }, [])
  useEffect(() => {
    if (projectId !== undefined) loadSystems(projectId).then(setSystems, () => {})
  }, [projectId])
  useEffect(() => {
    if (projectId === undefined) return
    const f = readStatusFilter(new URLSearchParams(key))
    let live = true
    setLoading(true)
    statusApi.status(projectId, f.biz, f.system, f.weeks).then(
      (v) => {
        if (!live) return
        setView(v)
        setError(null)
      },
      (e: unknown) => live && setError(e instanceof ApiError ? e.message : '현황을 불러오지 못했습니다.'),
    ).finally(() => live && setLoading(false))
    return () => {
      live = false
    }
  }, [projectId, key, tick])

  const set = (change: Partial<StatusFilter>) => setParams((p) => writeStatusFilter(p, change), { replace: true })
  const typeLabel = (type: string) => meta?.itemTypes.find((t) => t.code === type)?.label ?? type
  const typeOrder = (type: string) => meta?.itemTypes.findIndex((t) => t.code === type) ?? 0
  const workflow = (type: string) => meta?.itemTypes.find((t) => t.code === type)?.defaultStatuses ?? []

  return (
    <section className="page statuspage" aria-label="현황">
      <header className="listhead">
        <h2>현황</h2>
        {view && <span className="meta" aria-label="기준 시각">{seoulText(view.at)} 기준</span>}
        <button type="button" className="btn sm" disabled={loading} onClick={() => setTick((n) => n + 1)}>
          {loading ? '불러오는 중…' : '새로고침'}
        </button>
        <Link className="btn sm" to={weeklyLink(null, filter.biz)}>주간 보고</Link>
      </header>
      <form className="sfilters" role="search" aria-label="현황 필터" onSubmit={(e) => e.preventDefault()}>
        <BizPicker bizList={bizList} chosen={filter.biz} onChange={(biz) => set({ biz })} />
        {(systemsShown(systems.length) || filter.system !== null) && (
          <label>현행 시스템
            <select className="sel sm" aria-label="현행 시스템" value={filter.system ?? ''}
              onChange={(e) => set({ system: e.target.value === '' ? null : Number(e.target.value) })}>
              <option value="">전체</option>
              {systems.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </label>
        )}
        <label>기간
          <select className="sel sm" aria-label="기간" value={filter.weeks} onChange={(e) => set({ weeks: Number(e.target.value) })}>
            {WEEK_CHOICES.map((w) => <option key={w} value={w}>최근 {w}주</option>)}
          </select>
        </label>
      </form>
      {error && <p className="error" role="alert">{error}</p>}
      {!view || !meta ? (!error && <p className="meta">불러오는 중…</p>) : (
        <div className="sbody">
          <h3>요구사항</h3>
          <ReqTable view={view} type="BIZ_REQ" label={typeLabel('BIZ_REQ')} statuses={statusColumns(view, 'BIZ_REQ', workflow('BIZ_REQ'))}
            filter={filter} />
          <ReqTable view={view} type="BA_REQ" label={typeLabel('BA_REQ')} statuses={statusColumns(view, 'BA_REQ', workflow('BA_REQ'))}
            filter={filter} rate />
          <h3>누락 점검</h3>
          <p className="meta">요구사항추적표의 누락 점검과 같은 기준입니다. 숫자를 누르면 그 항목만 목록에서 봅니다. 해당 없음은 누락에서 뺀 항목이고, 누르면 사유를 봅니다.</p>
          <GapTable view={view} filter={filter} typeLabel={typeLabel} typeOrder={typeOrder} />
          <h3>주별 추이</h3>
          <Trend view={view} filter={filter} />
        </div>
      )}
    </section>
  )
}

function Count({ n, to, label }: { n: number; to: string; label: string }) {
  return n === 0 ? <span className="zero">0</span> : <Link to={to} aria-label={label}>{number(n)}</Link>
}

function ReqTable({ view, type, label, statuses, filter, rate }: {
  view: StatusView
  type: string
  label: string
  statuses: string[]
  filter: StatusFilter
  rate?: boolean
}) {
  const rows: Row[] = [...view.biz, 'total']
  return (
    <table className="tbl stbl" aria-label={label}>
      <caption>{label}</caption>
      <thead>
        <tr>
          <th scope="col">업무</th>
          {statuses.map((s) => <th key={s} scope="col">{s}</th>)}
          <th scope="col">합계</th>
          {rate && <th scope="col" title="작성중을 지난 것 가운데 확인완료의 비율">확인율</th>}
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => {
          const counts = statusCounts(view, type, row)
          const total = [...counts.values()].reduce((a, b) => a + b, 0)
          const name = rowName(row)
          return (
            <tr key={row === 'total' ? 'total' : row.id ?? 'none'} className={row === 'total' ? 'stotal' : undefined}>
              <th scope="row">{name}</th>
              {statuses.map((s) => (
                <td key={s}><Count n={counts.get(s) ?? 0} to={statusLink(type, s, row, filter)} label={`${name} ${label} ${s} ${counts.get(s) ?? 0}`} /></td>
              ))}
              <td><Count n={total} to={listLink(type, { biz: rowBiz(row, filter), system: filter.system })} label={`${name} ${label} 합계 ${total}`} /></td>
              {rate && <td aria-label="확인율">{percent(confirmRate(counts))}</td>}
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}

function GapTable({ view, filter, typeLabel, typeOrder }: {
  view: StatusView
  filter: StatusFilter
  typeLabel: (type: string) => string
  typeOrder: (type: string) => number
}) {
  const rows: Row[] = [...view.biz, 'total']
  const gaps = Object.entries(view.gapLabels)
  return (
    <table className="tbl stbl sgaps" aria-label="누락 점검">
      <thead>
        <tr>
          <th scope="col">업무</th>
          {gaps.map(([gap, label]) => <th key={gap} scope="col">{label}</th>)}
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => {
          const name = rowName(row)
          return (
            <tr key={row === 'total' ? 'total' : row.id ?? 'none'} className={row === 'total' ? 'stotal' : undefined}>
              <th scope="row">{name}</th>
              {gaps.map(([gap, label]) => {
                const counts = gapCounts(view, gap, row).sort((a, b) => typeOrder(a[0]) - typeOrder(b[0]))
                const setAside = gap === NEW_WITHOUT_REQ ? notApplicableCount(view, row) : 0
                return (
                  <td key={gap}>
                    {counts.length === 0 && setAside === 0 ? <span className="zero">0</span> : (
                      <ul className="sbytype">
                        {counts.map(([type, n]) => (
                          <li key={type}>
                            <Link to={gapLink(type, gap, row, filter)} aria-label={`${name} ${label} ${typeLabel(type)} ${n}`}>
                              {typeLabel(type)} <b>{number(n)}</b>
                            </Link>
                          </li>
                        ))}
                        {setAside > 0 && (
                          <li className="sna">
                            <Link to={notApplicableLink(row, filter)} aria-label={`${name} 해당 없음 ${setAside}`}>해당 없음 <b>{number(setAside)}</b></Link>
                          </li>
                        )}
                      </ul>
                    )}
                  </td>
                )
              })}
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}

const SERIES = [
  { key: 'created', label: '생성', title: '새로 만든 현업·BA 요구사항' },
  { key: 'submitted', label: '제출', title: '제출된 현업 요구사항' },
  { key: 'confirmed', label: '확인완료', title: '확인완료된 BA 요구사항' },
] as const

function Trend({ view, filter }: { view: StatusView; filter: StatusFilter }) {
  const max = Math.max(1, ...view.trend.flatMap((w) => SERIES.map((s) => w[s.key])))
  const last = view.trend.length - 1
  return (
    <div className="strendbox">
      <ul className="slegend" aria-label="범례">
        {SERIES.map((s) => <li key={s.key} title={s.title}><i className={`s-${s.key}`} />{s.label}</li>)}
      </ul>
      <ul className="strend" aria-label="주별 추이">
        {view.trend.map((w, i) => (
          <li key={w.monday}>
            <div className="sbars">
              {SERIES.map((s) => (
                <span key={s.key} role="img" className={`sbar s-${s.key}`} aria-label={`${s.label} ${w[s.key]}`} title={`${s.title} ${w[s.key]}`}
                  style={{ blockSize: `${(w[s.key] / max) * 100}%` }}>
                  {w[s.key] > 0 && <em>{number(w[s.key])}</em>}
                </span>
              ))}
            </div>
            <Link to={weeklyLink(w.monday, filter.biz)} title="이 주의 주간 보고">{i === last ? '이번 주' : shortDay(w.monday)}</Link>
          </li>
        ))}
      </ul>
    </div>
  )
}
