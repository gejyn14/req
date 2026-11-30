import { useEffect, useState } from 'react'
import { Link, useLocation } from 'react-router'
import { useAddressParams } from '../address'
import { api, ApiError } from '../api/http'
import { baselineOption, baselinesPath, type BaselineView } from '../baseline/api'
import { useBiz } from '../biz/BizContext'
import { CopyLink } from '../CopyLink'
import { BUILD_RULE, buildFigure } from '../flow/BuildLine'
import { listLink } from '../grid/listLink'
import { loadSystems, systemsShown, type SystemRef } from '../lookups'
import { SETS_ASIDE } from '../matrix/gapList'
import { loadMeta, type Meta } from '../meta'
import { platform } from '../platform'
import { seoulText } from '../time'
import { PageTabs } from '../ui/PageTabs'
import { ErrorNote, Loading } from '../ui/State'
import { statusApi, type Numbers, type StatusView } from './api'
import { BizPicker, reportBiz, writeReportBiz } from './BizPicker'
import {
  buildOf, compareText, confirmRate, delta, docCounts, docLink, docTypes, doneRate, fileSafe, gapCount, gapLink, gapTotal,
  gapTypes, notApplicableCount, notApplicableLink, number, percent, readStatusFilter,
  reviewCounts, reviewRate, reviewTypes, rowBiz, seoulDate, seoulDay, shortDay, statusColumns, statusCounts, statusLink, thenOf, WEEK_CHOICES,
  weeklyLink, writeStatusFilter, type Row, type StatusFilter,
} from './model'
import './status.css'

const rowName = (row: Row) => (row === 'total' ? '합계' : row.name)
const rowKey = (row: Row) => (row === 'total' ? 'total' : row.id ?? 'none')
const ORIGINS = [['신규', 'added'], ['변경', 'changed'], ['현행', 'kept']] as const
const COUNT_NOTE = '숫자를 누르면 그 항목 목록이 열립니다.'
const DAY = /^\d{4}-\d{2}-\d{2}$/

/**
 * `/status`: the 현황 of the chosen 업무 and 현행 시스템, for every role. The 요약 and the weekly trend, then 요구사항 by
 * status, 문서화 of each 산출물 type and the 추적표's 누락 점검 lists by type; every count opens the list it counts (내 것만
 * off, the filter in the list's address), and under each table is how it counts. With a 비교 기준 (지난주, a day, a
 * 기준선), every number of every table but the trend has that point's number and 증감 under it.
 */
export function StatusPage() {
  const { project, own } = useBiz()
  const [params, write] = useAddressParams()
  const here = useLocation()
  const filter = { ...readStatusFilter(params), biz: reportBiz(params, own) }
  const key = writeStatusFilter(new URLSearchParams(), filter).toString()
  const [view, setView] = useState<StatusView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [tick, setTick] = useState(0)
  const [meta, setMeta] = useState<Meta | null>(null)
  const [systems, setSystems] = useState<SystemRef[]>([])
  const [baselines, setBaselines] = useState<BaselineView[]>([])
  const projectId = project?.id

  useEffect(() => {
    loadMeta().then(setMeta, () => {})
  }, [])
  useEffect(() => {
    if (projectId === undefined) return
    loadSystems(projectId).then(setSystems, () => {})
    api.get<BaselineView[]>(baselinesPath(projectId)).then(setBaselines, () => {})
  }, [projectId])
  useEffect(() => {
    if (projectId === undefined) return
    const f = readStatusFilter(new URLSearchParams(key))
    let live = true
    setLoading(true)
    statusApi.status(projectId, f.biz, f.system, f.weeks, f.compare).then(
      (v) => {
        if (!live) return
        setView(v)
        setError(null)
      },
      (e: unknown) => live && setError(e instanceof ApiError ? e.message : '현황을 불러오지 못했습니다. 새로 고쳐 보세요.'),
    ).finally(() => live && setLoading(false))
    return () => {
      live = false
    }
  }, [projectId, key, tick])

  const set = (change: Partial<StatusFilter>) => write((p) => writeStatusFilter(p, change), { replace: true })
  const typeLabel = (type: string) => meta?.itemTypes.find((t) => t.code === type)?.label ?? type
  const typeCodes = meta?.itemTypes.map((t) => t.code) ?? []
  const workflow = (type: string) => meta?.itemTypes.find((t) => t.code === type)?.defaultStatuses ?? []

  return (
    <section className="page statuspage" aria-label="현황">
      <PageTabs label="보고" pages={[{ to: '/status', label: '현황' }, { to: weeklyLink(null, filter.biz, own.length > 0), label: '주간 보고' }]} />
      <header className="listhead">
        <h2>현황</h2>
        {view && <span className="meta" aria-label="기준 시각">{seoulText(view.at)} 기준</span>}
        <button type="button" className="btn sm" disabled={loading} onClick={() => setTick((n) => n + 1)}>
          {loading ? '불러오는 중…' : '새로고침'}
        </button>
        {view && (
          <span className="meta" aria-label="기록 시작" title="이 숫자는 매일 밤과 기준선을 만들 때 업무별로 기록됩니다.">
            기록 시작: {view.recordedSince ?? '아직 없음'}
          </span>
        )}
        <button type="button" className="btn sm" disabled={!view || !project} title="표마다 시트 하나, 숫자만 담습니다."
          onClick={() => project && view && platform.download(statusApi.statusExportUrl(project.id, filter.biz, filter.system, filter.compare),
            `${fileSafe(project.name)}_현황_${seoulDay(view.at)}.xlsx`)}>
          엑셀 내보내기
        </button>
        <CopyLink what="이 현황" path={() => here.pathname + here.search} />
      </header>
      <form className="sfilters" role="search" aria-label="현황 필터" onSubmit={(e) => e.preventDefault()}>
        <BizPicker chosen={filter.biz} onChange={(pick) => write((p) => writeReportBiz(p, pick, own), { replace: true })} />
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
        <ComparePicker compare={filter.compare} baselines={baselines} since={view?.recordedSince ?? null} current={view?.then?.label ?? null}
          onChange={(compare) => set({ compare })} />
      </form>
      {view?.then && <p className="sthenline" aria-label="비교 기준 설명">{compareText(view.then)}</p>}
      {error && <ErrorNote>{error}</ErrorNote>}
      {!view || !meta ? (!error && <Loading />) : (
        // What is looked at first comes first: the 요약, the trend, then the tables, side by side where the width holds them.
        <div className="sbody">
          <Headline view={view} filter={filter} typeLabel={typeLabel} statuses={(type) => statusColumns(view, type, workflow(type))} />
          <h3>주별 추이</h3>
          <Trend view={view} filter={filter} />
          <h3>요구사항</h3>
          <div className="sgrid">
            <div className="scell">
              <ReqTable view={view} type="BIZ_REQ" label={typeLabel('BIZ_REQ')} statuses={statusColumns(view, 'BIZ_REQ', workflow('BIZ_REQ'))}
                filter={filter} />
            </div>
            <div className="scell">
              <ReqTable view={view} type="BA_REQ" label={typeLabel('BA_REQ')} statuses={statusColumns(view, 'BA_REQ', workflow('BA_REQ'))}
                filter={filter} rate build />
            </div>
            <div className="scell">
              <ReqTable view={view} type="IT_REQ" label={typeLabel('IT_REQ')} statuses={statusColumns(view, 'IT_REQ', workflow('IT_REQ'))}
                filter={filter} build />
            </div>
          </div>
          <p className="snote">{view.sentences.confirm} {COUNT_NOTE}</p>
          <div className="sgrid">
            <div className="scell">
              <h3>문서화</h3>
              <DocSection view={view} filter={filter} types={typeCodes} typeLabel={typeLabel} onPick={(doc) => set({ doc })} />
            </div>
            {reviewTypes(view, typeCodes).length > 0 && (
              <div className="scell">
                <h3>현행 분석 검토</h3>
                <ReviewSection view={view} types={reviewTypes(view, typeCodes)} typeLabel={typeLabel} />
              </div>
            )}
            <div className="scell">
              <h3>누락 점검</h3>
              <GapSection view={view} filter={filter} types={typeCodes} typeLabel={typeLabel} onPick={(missing) => set({ missing })} />
            </div>
          </div>
        </div>
      )}
    </section>
  )
}

/**
 * 비교 기준: none, 지난주 (the night of seven days ago), a day picked on a calendar, or a 기준선. Picking 날짜 starts at
 * yesterday.
 */
function ComparePicker({ compare, baselines, since, current, onChange }: {
  compare: string | null
  baselines: BaselineView[]
  since: string | null
  /** The point's label as the 현황 named it, for a 기준선 not in the list (yet). */
  current: string | null
  onChange: (compare: string | null) => void
}) {
  const mode = compare === null ? '' : DAY.test(compare) ? 'day' : compare
  const listed = compare === null || compare === 'week' || DAY.test(compare) || baselines.some((b) => `baseline-${b.id}` === compare)
  return (
    <>
      <label>비교 기준
        <select className="sel sm" aria-label="비교 기준" value={mode}
          onChange={(e) => onChange(e.target.value === '' ? null : e.target.value === 'day' ? seoulDate(-1) : e.target.value)}>
          <option value="">비교 안 함</option>
          <option value="week">지난주</option>
          <option value="day">날짜 고르기</option>
          {!listed && compare !== null && <option value={compare}>{current ?? '기준선'}</option>}
          {baselines.length > 0 && (
            <optgroup label="기준선">
              {baselines.map((b) => <option key={b.id} value={`baseline-${b.id}`}>{baselineOption(b)}</option>)}
            </optgroup>
          )}
        </select>
      </label>
      {mode === 'day' && compare !== null && (
        <label>날짜
          <input type="date" className="inp sm" aria-label="비교 날짜" value={compare} min={since ?? undefined} max={seoulDate(0)}
            onChange={(e) => DAY.test(e.target.value) && onChange(e.target.value)} />
        </label>
      )}
    </>
  )
}

function Count({ n, to, label }: { n: number; to: string; label: string }) {
  return n === 0 ? <span className="zero">0</span> : <Link to={to} aria-label={label}>{number(n)}</Link>
}

/**
 * Under a number set beside the 비교 기준: that point's number and 증감, or 기록 없음 where its record holds none of the
 * row (or never counted it: `then` undefined). Nothing when no 비교 기준 is chosen (`old` undefined).
 */
function Was({ old, now, then, rate }: {
  old: Numbers | null | undefined
  now: number | null
  then: (n: Numbers) => number | null | undefined
  rate?: boolean
}) {
  if (old === undefined) return null
  const value = old === null ? undefined : then(old)
  if (value === undefined) return <span className="sthen none">기록 없음</span>
  if (value === 0 && now === 0) return null
  const shown = rate ? percent(value) : value === null ? '–' : number(value)
  return <span className="sthen">{shown} · {delta(now, value, rate)}</span>
}

/**
 * The numbers a PM asks first, before any table: 확인율 with what it counts, then each requirement type's total with the
 * statuses that hold any ("제출 1 · 분석중 1", "모두 확인요청", "아직 없음"); a total opens its list.
 */
function Headline({ view, filter, typeLabel, statuses }: {
  view: StatusView
  filter: StatusFilter
  typeLabel: (type: string) => string
  statuses: (type: string) => string[]
}) {
  const ba = statusCounts(view, 'BA_REQ', 'total')
  const tiles = ['BIZ_REQ', 'BA_REQ', 'IT_REQ'].map((type) => {
    const counts = statusCounts(view, type, 'total')
    const total = [...counts.values()].reduce((a, b) => a + b, 0)
    const held = statuses(type).filter((st) => (counts.get(st) ?? 0) > 0)
    const sub = total === 0 ? '아직 없음' : held.length === 1 ? `모두 ${held[0]}` : held.map((st) => `${st} ${number(counts.get(st) ?? 0)}`).join(' · ')
    return { type, label: typeLabel(type), total, sub }
  })
  return (
    <ul className="stiles" aria-label="요약">
      <li className="stile">
        <span className="stlabel">확인율</span>
        <b className="stvalue">{percent(confirmRate(ba))}</b>
        <span className="stsub">확인요청 {number(ba.get('확인요청') ?? 0)} · 확인완료 {number(ba.get('확인완료') ?? 0)}</span>
      </li>
      {tiles.map((t) => (
        <li key={t.type} className="stile">
          <span className="stlabel">{t.label}</span>
          {t.total === 0 ? <b className="stvalue zero">0</b> : (
            <Link className="stvalue" to={listLink(t.type, { biz: rowBiz('total', filter), system: filter.system })} aria-label={`${t.label} ${t.total}`}>
              {number(t.total)}
            </Link>
          )}
          <span className="stsub">{t.sub}</span>
        </li>
      ))}
    </ul>
  )
}

function ReqTable({ view, type, label, statuses, filter, rate, build }: {
  view: StatusView
  type: string
  label: string
  statuses: string[]
  filter: StatusFilter
  rate?: boolean
  /** A 구현 진행 column (BA 요구사항, IT 요건): now only, so no 비교 기준 beside it. */
  build?: boolean
}) {
  const sum = (m: Map<string, number>) => [...m.values()].reduce((a, b) => a + b, 0)
  // An 업무 with none of the type, now and at the 비교 기준, is named below the table, not a row of zeros.
  const empty = view.biz.filter((row) => {
    const old = thenOf(view, row)
    return sum(statusCounts(view, type, row)) === 0 && (!old || sum(statusCounts(old, type, row)) === 0)
  })
  const [unfolded, setUnfolded] = useState(false)
  const rows: Row[] = [...view.biz.filter((row) => unfolded || !empty.includes(row)), 'total']
  return (
    <>
      <div className="stblwrap">
        <table className="tbl stbl" aria-label={label}>
          <caption>{label}</caption>
          <thead>
            <tr>
              <th scope="col">업무</th>
              {statuses.map((s) => <th key={s} scope="col">{s}</th>)}
              <th scope="col">합계</th>
              {rate && <th scope="col">확인율</th>}
              {build && <th scope="col" title={BUILD_RULE}>구현 진행</th>}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const counts = statusCounts(view, type, row)
              const total = sum(counts)
              const name = rowName(row)
              const old = thenOf(view, row)
              return (
                <tr key={rowKey(row)} className={row === 'total' ? 'stotal' : undefined}>
                  <th scope="row">{name}</th>
                  {statuses.map((s) => (
                    <td key={s} aria-label={`${name} ${label} ${s}`}>
                      <Count n={counts.get(s) ?? 0} to={statusLink(type, s, row, filter)} label={`${name} ${label} ${s} ${counts.get(s) ?? 0}`} />
                      <Was old={old} now={counts.get(s) ?? 0} then={(n) => statusCounts(n, type, row).get(s) ?? 0} />
                    </td>
                  ))}
                  <td aria-label={`${name} ${label} 합계`}>
                    <Count n={total} to={listLink(type, { biz: rowBiz(row, filter), system: filter.system })} label={`${name} ${label} 합계 ${total}`} />
                    <Was old={old} now={total} then={(n) => sum(statusCounts(n, type, row))} />
                  </td>
                  {rate && (
                    <td aria-label={`${name} ${label} 확인율`}>
                      {percent(confirmRate(counts))}
                      <Was old={old} now={confirmRate(counts)} then={(n) => confirmRate(statusCounts(n, type, row))} rate />
                    </td>
                  )}
                  {build && <td aria-label={`${name} ${label} 구현 진행`}>{buildFigure(buildOf(view, type, row))}</td>}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      {empty.length > 0 && (
        <p className="sfold">
          항목 없는 업무 {empty.length}: {empty.map(rowName).join(' · ')}{' '}
          <button type="button" className="linkbtn" aria-expanded={unfolded} aria-label={`${label} 항목 없는 업무 ${unfolded ? '접기' : '펼치기'}`}
            onClick={() => setUnfolded(!unfolded)}>{unfolded ? '접기' : '펼치기'}</button>
        </p>
      )}
    </>
  )
}

/** Buttons choosing what a table below them shows, each with its number (and its 해당 없음, kept apart); the address keeps the choice. */
function Picker({ label, options, chosen, onPick }: {
  label: string
  options: { key: string; name: string; value: string; aside?: number }[]
  chosen: string
  onPick: (key: string) => void
}) {
  return (
    <div className="spick" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.key} type="button" className="btn sm" aria-pressed={o.key === chosen} onClick={() => onPick(o.key)}>
          {o.name} <b>{o.value}</b>{o.aside ? <span className="spna"> 해당 없음 {number(o.aside)}</span> : null}
        </button>
      ))}
    </div>
  )
}

/**
 * 문서화 of one 산출물 type per 업무: 전체, 미완료 (the 누락 점검's 문서화 미완료, so the count opens those rows), 완료율, and the
 * 구분. A 업무 whose template hides a required field, or adds one, is marked, and under the table is what it counts.
 */
function DocSection({ view, filter, types, typeLabel, onPick }: {
  view: StatusView
  filter: StatusFilter
  types: string[]
  typeLabel: (type: string) => string
  onPick: (type: string) => void
}) {
  const offered = docTypes(view, types)
  if (!offered.length) return <p className="meta">산출물이 아직 없습니다.</p>
  const type = filter.doc && offered.includes(filter.doc) ? filter.doc : offered[0]
  const label = typeLabel(type)
  const said = view.sentences
  const differs = said.biz[type] ?? {}
  const rows: Row[] = [...view.biz, 'total']
  const marked = view.biz.flatMap((b) => (b.id !== null && differs[b.id] ? [differs[b.id]] : []))
  return (
    <>
      <Picker label="문서화 산출물 종류" chosen={type} onPick={onPick}
        options={offered.map((t) => ({ key: t, name: typeLabel(t), value: percent(doneRate(docCounts(view, t, 'total'))) }))} />
      <div className="stblwrap">
        <table className="tbl stbl" aria-label={`${label} 문서화`}>
          <caption>{label} 문서화</caption>
          <thead>
            <tr>
              <th scope="col">업무</th>
              <th scope="col">전체</th>
              <th scope="col">미완료</th>
              <th scope="col">완료율</th>
              {ORIGINS.map(([name]) => <th key={name} scope="col">{name}</th>)}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const c = docCounts(view, type, row)
              const name = rowName(row)
              const own = row !== 'total' && row.id !== null ? differs[row.id] : undefined
              const old = thenOf(view, row)
              const was = (n: Numbers) => docCounts(n, type, row)
              return (
                <tr key={rowKey(row)} className={row === 'total' ? 'stotal' : undefined}>
                  <th scope="row">
                    {name}
                    {own && <span className="stag" title={own}>필수 칸 다름</span>}
                  </th>
                  <td aria-label={`${name} ${label} 전체`}>
                    <Count n={c.items} to={docLink(type, row, filter)} label={`${name} ${label} 전체 ${c.items}`} />
                    <Was old={old} now={c.items} then={(n) => was(n).items} />
                  </td>
                  <td aria-label={`${name} ${label} 미완료`}>
                    <Count n={c.undocumented} to={gapLink(type, 'UNDOCUMENTED', row, filter)} label={`${name} ${label} 미완료 ${c.undocumented}`} />
                    <Was old={old} now={c.undocumented} then={(n) => was(n).undocumented} />
                  </td>
                  <td aria-label={`${name} ${label} 완료율`}>
                    {percent(doneRate(c))}
                    <Was old={old} now={doneRate(c)} then={(n) => doneRate(was(n))} rate />
                  </td>
                  {ORIGINS.map(([origin, k]) => (
                    <td key={origin} aria-label={`${name} ${label} ${origin}`}>
                      <Count n={c[k]} to={docLink(type, row, filter, origin)} label={`${name} ${label} ${origin} ${c[k]}`} />
                      <Was old={old} now={c[k]} then={(n) => was(n)[k]} />
                    </td>
                  ))}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <div className="snote">
        <p>{said.done} {said.required[type]} {COUNT_NOTE}</p>
        {marked.map((m) => <p key={m}>필수 칸 다름: {m}</p>)}
        <p>{said.origin}</p>
      </div>
    </>
  )
}

/** 검토율 of what a 현행 분석 wrote: per 업무 and type, 검토 완료 of 전체, and over all types. */
function ReviewSection({ view, types, typeLabel }: { view: StatusView; types: string[]; typeLabel: (type: string) => string }) {
  const rows: Row[] = [...view.biz.filter((b) => reviewCounts(view, null, b).items > 0), 'total']
  const cell = (c: { items: number; reviewed: number }) => (c.items === 0 ? '–' : `${number(c.reviewed)} / ${number(c.items)} · ${percent(reviewRate(c))}`)
  /** A record kept before 검토율 was counted holds no reviews: 기록 없음. */
  const was = (n: Numbers, type: string | null, row: Row) => (n.reviews === null ? undefined : reviewRate(reviewCounts(n, type, row)))
  return (
    <>
      <div className="stblwrap">
        <table className="tbl stbl" aria-label="현행 분석 검토율">
          <caption>현행 분석 검토율</caption>
          <thead>
            <tr>
              <th scope="col">업무</th>
              {types.map((t) => <th key={t} scope="col">{typeLabel(t)}</th>)}
              <th scope="col">검토율</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const all = reviewCounts(view, null, row)
              const old = thenOf(view, row)
              return (
                <tr key={rowKey(row)} className={row === 'total' ? 'stotal' : undefined}>
                  <th scope="row">{rowName(row)}</th>
                  {types.map((t) => {
                    const c = reviewCounts(view, t, row)
                    return (
                      <td key={t} aria-label={`${rowName(row)} ${typeLabel(t)} 검토`}>
                        {cell(c)}
                        <Was old={old} now={reviewRate(c)} then={(n) => was(n, t, row)} rate />
                      </td>
                    )
                  })}
                  <td aria-label={`${rowName(row)} 검토율`}>
                    {percent(reviewRate(all))}
                    <Was old={old} now={reviewRate(all)} then={(n) => was(n, null, row)} rate />
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <p className="snote">{view.sentences.review}</p>
    </>
  )
}

/**
 * One 누락 점검 list per 업무, one number per type: the 합계 row and column add them up. 요구사항 없는 신규 항목 and 산출물
 * 없는 IT 요건 also show each 업무's 해당 없음 beside its 합계, outside it, opening the 추적표 list that says why each was set
 * aside.
 */
function GapSection({ view, filter, types, typeLabel, onPick }: {
  view: StatusView
  filter: StatusFilter
  types: string[]
  typeLabel: (type: string) => string
  onPick: (gap: string) => void
}) {
  const gaps = Object.entries(view.gapLabels)
  const gap = filter.missing && view.gapLabels[filter.missing] ? filter.missing : (gaps.find(([g]) => gapTotal(view, g) > 0) ?? gaps[0])[0]
  const label = view.gapLabels[gap]
  const shown = gapTypes(view, gap, types)
  const setAside = SETS_ASIDE.has(gap)
  const rows: Row[] = [...view.biz, 'total']
  const sum = (n: Numbers, row: Row) => shown.reduce((a, t) => a + gapCount(n, gap, t, row), 0)
  return (
    <>
      <Picker label="누락 점검 목록" chosen={gap} onPick={onPick}
        options={gaps.map(([g, name]) => ({ key: g, name, value: number(gapTotal(view, g)), aside: SETS_ASIDE.has(g) ? notApplicableCount(view, 'total', g) : 0 }))} />
      {shown.length === 0 && !(setAside && notApplicableCount(view, 'total', gap) > 0) ? <p className="meta">{label} 항목이 없습니다.</p> : (
        <div className="stblwrap">
          <table className="tbl stbl" aria-label="누락 점검">
            <caption>{label}</caption>
            <thead>
              <tr>
                <th scope="col">업무</th>
                {shown.map((t) => <th key={t} scope="col">{typeLabel(t)}</th>)}
                <th scope="col">합계</th>
                {setAside && <th scope="col" className="sna">해당 없음</th>}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const name = rowName(row)
                const counts = shown.map((t) => gapCount(view, gap, t, row))
                const na = setAside ? notApplicableCount(view, row, gap) : 0
                const old = thenOf(view, row)
                return (
                  <tr key={rowKey(row)} className={row === 'total' ? 'stotal' : undefined}>
                    <th scope="row">{name}</th>
                    {shown.map((t, i) => (
                      <td key={t} aria-label={`${name} ${label} ${typeLabel(t)}`}>
                        <Count n={counts[i]} to={gapLink(t, gap, row, filter)} label={`${name} ${label} ${typeLabel(t)} ${counts[i]}`} />
                        <Was old={old} now={counts[i]} then={(n) => gapCount(n, gap, t, row)} />
                      </td>
                    ))}
                    <td aria-label={`${name} ${label} 합계`}>
                      {number(counts.reduce((a, b) => a + b, 0))}
                      <Was old={old} now={counts.reduce((a, b) => a + b, 0)} then={(n) => sum(n, row)} />
                    </td>
                    {setAside && (
                      <td className="sna" aria-label={`${name} 해당 없음`}>
                        <Count n={na} to={notApplicableLink(row, filter, gap)} label={`${name} 해당 없음 ${na}`} />
                        <Was old={old} now={na} then={(n) => notApplicableCount(n, row, gap)} />
                      </td>
                    )}
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="snote">
        {view.gapRules[gap]} {COUNT_NOTE}
        {setAside && ` ${view.sentences.notApplicable} 해당 없음 수를 누르면 요구사항추적표에서 사유를 봅니다.`}
      </p>
    </>
  )
}

const SERIES = [
  { key: 'created', label: '생성', title: '새로 만든 현업·BA 요구사항' },
  { key: 'submitted', label: '제출', title: '제출된 현업 요구사항' },
  { key: 'confirmed', label: '확인완료', title: '확인완료된 BA 요구사항' },
] as const

function Trend({ view, filter }: { view: StatusView; filter: StatusFilter }) {
  const { own } = useBiz()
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
            <Link to={weeklyLink(w.monday, filter.biz, own.length > 0)} title="이 주의 주간 보고">{i === last ? '이번 주' : shortDay(w.monday)}</Link>
          </li>
        ))}
      </ul>
    </div>
  )
}
