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
}

const FILTERS = [
  { status: 'NEW', label: '새 의견' },
  { status: 'DONE', label: '처리 완료' },
  { status: null, label: '전체' },
] as const

type Filter = (typeof FILTERS)[number]['status']

const roleLabel = (r: Role) => ROLES.find((x) => x.value === r)?.label ?? r

/** 의견 the users sent, newest first, for ADMIN to read and mark done. */
export function FeedbackPage() {
  const [filter, setFilter] = useState<Filter>('NEW')
  const [rows, setRows] = useState<FeedbackView[] | null>(null)
  const [error, setError] = useState('')

  const load = useCallback(async (status: Filter) => {
    try {
      setRows(await api.get<FeedbackView[]>(status ? `/api/admin/feedback?status=${status}` : '/api/admin/feedback'))
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '의견을 불러오지 못했습니다. 새로 고쳐 보세요.')
    }
  }, [])

  useEffect(() => {
    void load(filter)
  }, [filter, load])

  const markDone = async (f: FeedbackView) => {
    setError('')
    try {
      await api.post(`/api/admin/feedback/${f.id}/done`)
      await load(filter)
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
      {error && <ErrorNote>{error}</ErrorNote>}
      {rows !== null && rows.length === 0 && <p className="meta">의견이 없습니다.</p>}
      {rows !== null && rows.length > 0 && (
        <table className="tbl" aria-label="의견">
          <thead>
            <tr><th>보낸 시각</th><th>보낸 사람</th><th>내용</th><th>화면</th><th>빌드</th><th>처리</th></tr>
          </thead>
          <tbody>
            {rows.map((f) => (
              <tr key={f.id}>
                <td className="nowrap">{seoulText(f.at)}</td>
                <td className="nowrap">{f.displayName} <span className="meta">{f.login} · {roleLabel(f.role)}</span></td>
                <td className="fbody">{f.body}</td>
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
