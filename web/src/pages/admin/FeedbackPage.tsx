import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router'
import { api, ApiError } from '../../api/http'
import { ROLES, type Role } from '../../api/types'
import { seoulText } from '../../time'
import { ErrorNote } from '../../ui/State'

/** One 의견 (req.feedback.FeedbackView). */
export interface FeedbackView {
  id: number
  projectId: number | null
  at: string
  login: string
  displayName: string
  role: Role
  page: string | null
  buildId: string | null
  body: string
  status: 'NEW' | 'DONE'
  doneBy: string | null
  doneAt: string | null
  /** What the sender came in to do, when they said. */
  purpose?: string | null
  /** The screens the sender had then, A or B. */
  variant?: 'A' | 'B' | null
}

const FILTERS = [
  { status: 'NEW', label: '새 의견' },
  { status: 'DONE', label: '처리 완료' },
  { status: null, label: '전체' },
] as const

type Filter = (typeof FILTERS)[number]['status']

/** The A/B filter: every sender, or those who had A or B. */
const VARIANTS = [
  { variant: null, label: '화면 전체' },
  { variant: 'A', label: 'A' },
  { variant: 'B', label: 'B' },
] as const

type VariantFilter = (typeof VARIANTS)[number]['variant']

/** GET /api/admin/feedback with the filters set. */
export function feedbackUrl(status: Filter, variant: VariantFilter): string {
  const q = new URLSearchParams()
  if (status) q.set('status', status)
  if (variant) q.set('variant', variant)
  const s = q.toString()
  return s ? `/api/admin/feedback?${s}` : '/api/admin/feedback'
}

const roleLabel = (r: Role) => ROLES.find((x) => x.value === r)?.label ?? r

/** 의견 the users sent, newest first, for ADMIN to read and mark done. */
export function FeedbackPage() {
  const [filter, setFilter] = useState<Filter>('NEW')
  const [variant, setVariant] = useState<VariantFilter>(null)
  const [rows, setRows] = useState<FeedbackView[] | null>(null)
  const [error, setError] = useState('')

  const load = useCallback(async (status: Filter, v: VariantFilter) => {
    try {
      setRows(await api.get<FeedbackView[]>(feedbackUrl(status, v)))
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '의견을 불러오지 못했습니다. 새로 고쳐 보세요.')
    }
  }, [])

  useEffect(() => {
    void load(filter, variant)
  }, [filter, variant, load])

  const markDone = async (f: FeedbackView) => {
    setError('')
    try {
      await api.post(`/api/admin/feedback/${f.id}/done`)
      await load(filter, variant)
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '처리하지 못했습니다. 잠시 뒤 다시 해 보세요.')
    }
  }

  return (
    <section className="page feedbackpage">
      <h2>의견</h2>
      <div className="segmented" role="group" aria-label="상태">
        {FILTERS.map((f) => (
          <button key={f.label} type="button" className="btn sm" aria-pressed={filter === f.status} onClick={() => setFilter(f.status)}>
            {f.label}
          </button>
        ))}
      </div>
      <div className="segmented" role="group" aria-label="화면 A/B">
        {VARIANTS.map((v) => (
          <button key={v.label} type="button" className="btn sm" aria-pressed={variant === v.variant} onClick={() => setVariant(v.variant)}>
            {v.label}
          </button>
        ))}
      </div>
      {error && <ErrorNote>{error}</ErrorNote>}
      {rows !== null && rows.length === 0 && <p className="meta">의견이 없습니다.</p>}
      {rows !== null && rows.length > 0 && (
        <table className="tbl" aria-label="의견">
          <thead>
            <tr><th>보낸 시각</th><th>보낸 사람</th><th>A/B</th><th>내용</th><th>하러 온 일</th><th>화면</th><th>빌드</th><th>처리</th></tr>
          </thead>
          <tbody>
            {rows.map((f) => (
              <tr key={f.id}>
                <td className="nowrap">{seoulText(f.at)}</td>
                <td className="nowrap">{f.displayName} <span className="meta">{f.login} · {roleLabel(f.role)}</span></td>
                <td>{f.variant ?? ''}</td>
                <td className="fbody">{f.body}</td>
                <td className="fbody">{f.purpose ?? ''}</td>
                <td>{f.page && <Link className="mono" to={f.page}>{f.page}</Link>}</td>
                <td className="mono">{f.buildId}</td>
                <td className="nowrap">
                  {f.status === 'NEW'
                    ? <button className="btn sm" type="button" onClick={() => void markDone(f)}>완료로 표시</button>
                    : <span className="meta">{f.doneBy} · {f.doneAt && seoulText(f.doneAt)}</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  )
}
