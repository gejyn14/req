import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { useAddressParams } from '../address'
import { ApiError } from '../api/http'
import { useBiz } from '../biz/BizContext'
import { listLink } from '../grid/listLink'
import { useHashTarget } from '../hashTarget'
import { platform } from '../platform'
import { seoulText } from '../time'
import { PageTabs } from '../ui/PageTabs'
import { ErrorNote, Loading } from '../ui/State'
import { statusApi, type Change, type Kind, type Place, type Waiting, type WeeklyReport } from './api'
import { BizPicker, reportBiz, writeReportBiz } from './BizPicker'
import { fileSafe, mondayOf, number, shiftWeek, writeStatusFilter } from './model'
import './status.css'

const DAY_MS = 86_400_000
const anchor = (bizId: number | null, kind: Kind) => `w-${bizId ?? 'none'}-${kind}`

/**
 * `/status/weekly?week=2026-11-16`: what changed in one week (Monday to Sunday, Asia/Seoul) for the chosen 업무, read from
 * the recorded history; the last full week when none is named. Prints, and exports as one workbook.
 */
export function WeeklyPage() {
  const { project, own } = useBiz()
  const [params, write] = useAddressParams()
  const biz = reportBiz(params, own)
  const week = /^\d{4}-\d{2}-\d{2}$/.test(params.get('week') ?? '') ? params.get('week') : null
  const bizKey = biz.join(',')
  const [report, setReport] = useState<WeeklyReport | null>(null)
  const [error, setError] = useState<string | null>(null)
  const projectId = project?.id

  useEffect(() => {
    if (projectId === undefined) return
    let live = true
    statusApi.weekly(projectId, week, bizKey ? bizKey.split(',').map(Number) : []).then(
      (r) => {
        if (!live) return
        setReport(r)
        setError(null)
      },
      (e: unknown) => live && setError(e instanceof ApiError ? e.message : '주간 보고를 불러오지 못했습니다. 새로 고쳐 보세요.'),
    )
    return () => {
      live = false
    }
  }, [projectId, week, bizKey])
  useHashTarget(report !== null)

  const go = (monday: string) => write((p) => {
    p.set('week', monday)
    return p
  }, { replace: true })
  const thisMonday = report ? mondayOf(seoulText(report.at).slice(0, 10)) : null
  const exportWeek = () => {
    if (!report || projectId === undefined || !project) return
    platform.download(statusApi.weeklyExportUrl(projectId, report.week, biz), `${fileSafe(project.name)}_주간보고_${report.week.replaceAll('-', '')}.xlsx`)
  }

  return (
    <section className="page weeklypage" aria-label="주간 보고">
      <PageTabs label="보고" pages={[{ to: '/status', label: '현황' }, { to: '/status/weekly', label: '주간 보고' }]} />
      <header className="listhead">
        <h2>주간 보고</h2>
        {report && (
          <>
            <button type="button" className="btn sm" aria-label="이전 주" onClick={() => go(shiftWeek(report.week, -1))}>‹</button>
            <span className="wweek">{report.week} (월) ~ {sunday(report.week)} (일)</span>
            <button type="button" className="btn sm" aria-label="다음 주" disabled={!thisMonday || shiftWeek(report.week, 1) > thisMonday}
              onClick={() => go(shiftWeek(report.week, 1))}>›</button>
            <span className="meta" aria-label="기준 시각">{seoulText(report.at)} 기준</span>
          </>
        )}
        <div className="grow" />
        <Link className="btn sm" to={`/status${biz.length ? `?${writeStatusFilter(new URLSearchParams(), { biz })}` : own.length ? '?biz=all' : ''}`}>현황</Link>
        <button type="button" className="btn sm" disabled={!report} onClick={() => platform.print()}>인쇄</button>
        <button type="button" className="btn sm" disabled={!report} title="요약, 업무별 변경, 대기 목록을 엑셀 파일 하나로" onClick={exportWeek}>
          엑셀 내보내기
        </button>
      </header>
      <form className="sfilters" role="search" aria-label="주간 보고 필터" onSubmit={(e) => e.preventDefault()}>
        <BizPicker chosen={biz} onChange={(pick) => write((p) => writeReportBiz(p, pick, own), { replace: true })} />
      </form>
      {error && <ErrorNote>{error}</ErrorNote>}
      {!report ? (!error && <Loading />) : <Report report={report} biz={biz} />}
    </section>
  )
}

/** `11월 27일 10:04` in Asia/Seoul. */
const monthDayTime = (iso: string) => {
  const [day, time] = seoulText(iso).split(' ')
  const [, m, d] = day.split('-')
  return `${Number(m)}월 ${Number(d)}일 ${time}`
}

const sunday = (monday: string) => {
  const d = new Date(`${monday}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + 6)
  return d.toISOString().slice(0, 10)
}

/** `biz`: the 업무 chosen (none: every one), which 모두 보기 keeps. */
function Report({ report, biz }: { report: WeeklyReport; biz: number[] }) {
  const kinds = Object.entries(report.kinds) as [Kind, string][]
  const count = new Map(report.counts.map((c) => [`${c.kind}|${c.bizId}`, c.count]))
  const changes = new Map<string, Change[]>()
  for (const c of report.changes) {
    const k = `${c.kind}|${c.bizId}`
    changes.set(k, [...(changes.get(k) ?? []), c])
  }
  const bizName = (id: number | null) => report.biz.find((b) => b.id === id)?.name ?? (id === null ? '업무 없음' : '')
  const changed = report.biz.filter((b) => report.changes.some((c) => c.bizId === b.id))
  const unchanged = report.biz.filter((b) => !changed.includes(b))
  return (
    <div className="sbody">
      <ul className="wnotes">
        <li>연결은 양쪽 끝의 업무에 각각 셉니다. 합계에는 한 번만 셉니다.</li>
        <li>항목은 지금 속한 업무로 셉니다. 삭제된 항목도 셉니다.</li>
      </ul>
      <table className="tbl stbl" aria-label="주간 변경">
        <thead>
          <tr>
            <th scope="col">업무</th>
            {kinds.map(([k, label]) => <th key={k} scope="col">{label}</th>)}
          </tr>
        </thead>
        <tbody>
          {report.biz.map((b) => (
            <tr key={b.id ?? 'none'}>
              <th scope="row">{b.name}</th>
              {kinds.map(([k, label]) => {
                const n = count.get(`${k}|${b.id}`) ?? 0
                return (
                  <td key={k}>
                    {n === 0 ? <span className="zero">0</span> : <a href={`#${anchor(b.id, k)}`} aria-label={`${b.name} ${label} ${n}`}>{number(n)}</a>}
                  </td>
                )
              })}
            </tr>
          ))}
          <tr className="stotal">
            <th scope="row">합계</th>
            {kinds.map(([k, label]) => <td key={k} aria-label={`합계 ${label}`}>{number(report.totals[k] ?? 0)}</td>)}
          </tr>
        </tbody>
      </table>
      {report.unrecorded.map((u) => (
        <p key={u.kind} className="meta">{report.kinds[u.kind]}은 {monthDayTime(u.since)}부터 셉니다.</p>
      ))}

      <h3>확인요청 대기</h3>
      <WaitingHead what="확인요청" shown={report.confirmWaiting.length} total={report.confirmWaitingCount}
        all={listLink('BA_REQ', { status: '확인요청', biz: biz.length ? biz : 'all' })} />
      <WaitingTable label="확인요청 대기" rows={report.confirmWaiting} at={report.at} since="요청 시각" by="요청한 사람" bizName={bizName} />
      <h3>영향확인 대기</h3>
      <WaitingHead what="영향확인" shown={report.impactWaiting.length} total={report.impactWaitingCount} />
      <WaitingTable label="영향확인 대기" rows={report.impactWaiting} at={report.at} since="시작" bizName={bizName} />

      <h3>업무별 변경</h3>
      {changed.map((b) => <BizChanges key={b.id ?? 'none'} place={b} kinds={kinds} changes={changes} count={count} />)}
      {unchanged.length > 0 && <p className="meta">변경 없음: {unchanged.map((b) => b.name).join(', ')}</p>}
    </div>
  )
}

/** What a waiting list shows: all of them, or how many of how many, with where the rest are (`all`). */
function WaitingHead({ what, shown, total, all }: { what: string; shown: number; total: number; all?: string }) {
  if (total <= shown) return <p className="meta">지금 열려 있는 {what} 가운데 오래 기다린 순입니다.</p>
  return (
    <p className="meta">
      <b>{number(total)}건 중 오래된 {number(shown)}건</b>입니다. 엑셀 내보내기에는 모두 담깁니다.
      {all && <> <Link to={all}>모두 보기</Link></>}
    </p>
  )
}

function WaitingTable({ label, rows, at, since, by, bizName }: {
  label: string
  rows: Waiting[]
  at: string
  since: string
  by?: string
  bizName: (id: number | null) => string
}) {
  if (rows.length === 0) return <p className="meta">없음</p>
  return (
    <table className="tbl wlist" aria-label={label}>
      <thead>
        <tr>
          <th scope="col">코드</th>
          <th scope="col">이름</th>
          <th scope="col">업무</th>
          <th scope="col">{since}</th>
          <th scope="col">대기</th>
          {by && <th scope="col">{by}</th>}
          <th scope="col">내용</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((w) => (
          <tr key={w.item.id}>
            <td><Link to={`/items/${w.item.id}`}>{w.item.code}</Link></td>
            <td>{w.item.name}</td>
            <td>{bizName(w.bizId)}</td>
            <td className="nowrap">{seoulText(w.since)}</td>
            <td className="wnum">{Math.floor((Date.parse(at) - Date.parse(w.since)) / DAY_MS)}일</td>
            {by && <td>{w.by?.name ?? ''}</td>}
            <td>{w.note}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

function BizChanges({ place, kinds, changes, count }: {
  place: Place
  kinds: [Kind, string][]
  changes: Map<string, Change[]>
  count: Map<string, number>
}) {
  const shown = kinds.filter(([k]) => changes.has(`${k}|${place.id}`))
  return (
    <section className="wchanges" aria-label={`${place.name} 변경`}>
      <h4>{place.name}</h4>
      {shown.map(([k, label]) => {
        const rows = [...changes.get(`${k}|${place.id}`)!].sort((a, b) => b.at.localeCompare(a.at))
        const all = count.get(`${k}|${place.id}`) ?? rows.length
        return (
          <div key={k} id={anchor(place.id, k)}>
            <h4>{label} {number(all)}</h4>
            <table className="tbl wlist" aria-label={`${place.name} ${label}`}>
              <thead>
                <tr>
                  <th scope="col">코드</th>
                  <th scope="col">이름</th>
                  <th scope="col">시각</th>
                  <th scope="col">누가</th>
                  <th scope="col">내용</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((c, i) => (
                  <tr key={`${c.item.id}-${i}`}>
                    <td>{c.deleted ? <span className="wdel">{c.item.code}</span> : <Link to={`/items/${c.item.id}`}>{c.item.code}</Link>}</td>
                    <td>{c.item.name}{c.deleted && <span className="wdel"> (삭제됨)</span>}</td>
                    <td className="nowrap">{seoulText(c.at)}</td>
                    <td>{c.by?.name ?? ''}</td>
                    <td>{c.detail}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {all > rows.length && <p className="wmore">처음 {number(rows.length)}건만 보입니다. 엑셀 내보내기에는 모두 있습니다.</p>}
          </div>
        )
      })}
    </section>
  )
}
