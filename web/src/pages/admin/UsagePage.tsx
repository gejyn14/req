import { useEffect, useState } from 'react'
import { ApiError, api } from '../../api/http'
import { ROLES } from '../../api/types'
import { useBiz } from '../../biz/BizContext'
import { loadMeta, type Meta } from '../../meta'
import { seoulText } from '../../time'
import { ErrorNote } from '../../ui/State'
import { PageViews } from './PageViews'
import { bizLogins, bizReqShare, byRole, windowDays, type RoleRow, type UsageView } from './usage'

const percent = (part: number, whole: number) => `${Math.round((part * 100) / whole)}%`
/** The days the logins by 업무 show, newest first: a week, so 50 업무 fit on a screen. */
const BIZ_DAYS = 7

/** 사용 현황: whether people use req, over the last 30 days, by role and by 업무 (USAGE: 관리자, PM). */
export function UsagePage() {
  const { project } = useBiz()
  const [usage, setUsage] = useState<UsageView | null>(null)
  const [meta, setMeta] = useState<Meta | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    loadMeta().then(setMeta, () => {})
  }, [])

  useEffect(() => {
    if (!project) return
    api.get<UsageView>(`/api/admin/projects/${project.id}/usage`).then(setUsage, (e: unknown) => {
      setError(e instanceof ApiError ? e.message : '사용 현황을 불러오지 못했습니다. 새로 고쳐 보세요.')
    })
  }, [project])

  if (error) return <section className="page"><h2>사용 현황</h2><ErrorNote>{error}</ErrorNote></section>
  if (!usage) return <section className="page"><h2>사용 현황</h2></section>

  const days = windowDays(usage.from, usage.to)
  const typeLabel = (code: string) => meta?.itemTypes.find((t) => t.code === code)?.label ?? code
  const types = (meta?.itemTypes.map((t) => t.code) ?? []).filter((code) => usage.created.some((c) => c.type === code))
  const today = usage.activeUsers.filter((a) => a.day === usage.to).reduce((n, a) => n + a.count, 0)
  const accounts = usage.accounts.reduce((n, a) => n + a.accounts, 0)
  const never = usage.accounts.reduce((n, a) => n + a.neverSignedIn, 0)
  const share = bizReqShare(usage.created)
  const shareTotal = share.written + share.imported

  return (
    <section className="page usage">
      <h2>사용 현황</h2>
      <p className="meta">{usage.from} ~ {usage.to} (최근 {days.length}일){project ? ` · ${project.name}` : ''}</p>
      <p className="usum" role="status" aria-label="요약">
        오늘 접속 {today}명 · {never === 0 ? `계정 ${accounts}개 모두 접속한 적이 있습니다.` : `계정 ${accounts}개 중 ${never}개는 아직 한 번도 접속하지 않았습니다.`}
      </p>

      <h3>계정과 작성</h3>
      <div className="ugrid">
        <table className="tbl utbl">
          <caption>역할별 계정</caption>
          <thead><tr><th>역할</th><th>계정</th><th>한 번도 접속 안 함</th></tr></thead>
          <tbody>
            {ROLES.map((r) => {
              const a = usage.accounts.find((x) => x.role === r.value)
              return <tr key={r.value}><th scope="row">{r.label}</th><td>{a?.accounts ?? 0}</td><td>{a?.neverSignedIn ?? 0}</td></tr>
            })}
          </tbody>
        </table>
        <section className="ushare" aria-labelledby="usage-share">
          <h4 id="usage-share">현업 요구사항 작성 경로</h4>
          <p>
            {shareTotal === 0
              ? `최근 ${days.length}일에 만든 현업 요구사항이 없습니다.`
              : `직접 작성 ${share.written}건 (${percent(share.written, shareTotal)}) · 가져오기 ${share.imported}건 (${percent(share.imported, shareTotal)})`}
          </p>
          {shareTotal > 0 && (
            <div className="ustack" aria-hidden="true">
              <span className="written" style={{ flexGrow: share.written }} />
              <span className="imported" style={{ flexGrow: share.imported }} />
            </div>
          )}
        </section>
        <RoleTable label="항목 종류별 작성" first="항목 종류" imported rows={byRole(types, usage.created, (c) => c.type, (c) => c.written, (c) => c.imported)}
          name={typeLabel} />
      </div>

      <h3>업무별</h3>
      <table className="tbl utbl">
        <caption className="sr">업무별 현황</caption>
        <thead><tr><th>업무</th><th>항목</th><th>필수 칸 빈 항목</th><th>최근 활동</th></tr></thead>
        <tbody>
          {usage.biz.map((b) => (
            <tr key={b.bizId ?? 'none'}>
              <th scope="row">{b.name ?? '(업무 없음)'}</th>
              <td>{b.items}</td>
              <td>
                {b.items === 0 ? b.undocumented : `${b.undocumented} (${percent(b.undocumented, b.items)})`}
                {b.items > 0 && <Bar value={b.undocumented} max={b.items} warn />}
              </td>
              <td>{b.lastActivity ? seoulText(b.lastActivity) : '-'}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <BizLogins usage={usage} days={days.slice(0, BIZ_DAYS)} />

      <h3>일별</h3>
      <div className="ugrid">
        <RoleTable label="일별 접속 사용자" first="날짜" rows={byRole(days, usage.activeUsers, (a) => a.day, (a) => a.count)} name={dayLabel} />
        <RoleTable label="일별 작성" first="날짜" imported rows={byRole(days, usage.created, (c) => c.day, (c) => c.written, (c) => c.imported)}
          name={dayLabel} />
        <RoleTable label="일별 댓글" first="날짜" rows={byRole(days, usage.comments, (c) => c.day, (c) => c.count)} name={dayLabel} />
      </div>

      <PageViews from={usage.from} to={usage.to} />

      <section aria-labelledby="usage-confirm">
        <h3 id="usage-confirm">확인 응답 시간</h3>
        <p className="meta">확인요청에 답하기까지 걸린 시간은 아직 세지 않습니다.</p>
      </section>
    </section>
  )
}

const dayLabel = (day: string) => day.slice(5)

/** Each 업무's people who signed in, per day of the last week; the accounts assigned to none last. */
function BizLogins({ usage, days }: { usage: UsageView; days: string[] }) {
  const rows = [
    ...usage.biz.flatMap((b) => (b.bizId === null ? [] : [{ key: String(b.bizId), name: b.name ?? '', assigned: String(b.assigned), on: bizLogins(usage, b.bizId) }])),
    { key: 'none', name: '배정 없음', assigned: '-', on: bizLogins(usage, null) },
  ]
  return (
    <>
      <h3>업무별 접속</h3>
      <table className="tbl utbl">
        <caption className="sr">업무별 접속</caption>
        <thead>
          <tr><th>업무</th><th>배정</th>{days.map((d) => <th key={d}>{d === usage.to ? '오늘' : dayLabel(d)}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key}>
              <th scope="row">{r.name}</th>
              <td>{r.assigned}</td>
              {days.map((d) => {
                const n = r.on.get(d) ?? 0
                return <td key={d} className={n === 0 ? 'zero' : undefined}>{n}</td>
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="meta">그 업무에 배정된 사람 중 그날 들어온 사람 수입니다. 여러 업무에 배정된 사람은 업무마다 셉니다. 배정 없음은 어느 업무에도 배정되지 않은 계정입니다.</p>
    </>
  )
}

/** Rows by role in the order of ROLES, then 가져오기 when `imported`, then the total with a bar against the largest. */
function RoleTable({ label, first, rows, name, imported = false }: {
  label: string
  first: string
  rows: RoleRow[]
  name: (key: string) => string
  imported?: boolean
}) {
  const max = Math.max(1, ...rows.map((r) => r.total))
  return (
    <table className="tbl utbl">
      <caption>{label}</caption>
      <thead>
        <tr>
          <th>{first}</th>
          {ROLES.map((r) => <th key={r.value}>{r.label}</th>)}
          {imported && <th>가져오기</th>}
          <th>합계</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.key}>
            <th scope="row">{name(r.key)}</th>
            {ROLES.map((role) => <td key={role.value} className={r.byRole[role.value] === 0 ? 'zero' : undefined}>{r.byRole[role.value]}</td>)}
            {imported && <td className={r.imported === 0 ? 'zero' : undefined}>{r.imported}</td>}
            <td className="utotal">{r.total}<Bar value={r.total} max={max} /></td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

function Bar({ value, max, warn = false }: { value: number; max: number; warn?: boolean }) {
  return <span className={warn ? 'ubar warn' : 'ubar'} aria-hidden="true"><span style={{ inlineSize: `${(value * 100) / max}%` }} /></span>
}
