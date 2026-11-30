import { useEffect, useState } from 'react'
import { ApiError, api } from '../../api/http'
import { ErrorNote } from '../../ui/State'

/** One variant's views of one kind of page in the period (req.usage.PageViews.Count). */
export interface PageViewCount {
  variant: 'A' | 'B'
  page: string
  views: number
  users: number
}

/** The kinds of page, in the order the table lists them. */
const PAGES: [string, string][] = [
  ['home', '홈'], ['search', '검색으로 연 화면'], ['owner', '화면·규칙 페이지'], ['item', '항목 상세'], ['list', '목록'],
  ['write', '요청 쓰기'], ['status', '현황'], ['other', '그 밖의 화면'],
]

/** Views and people of one variant and page kind. */
export function cell(rows: PageViewCount[], variant: 'A' | 'B', page: string): { views: number; users: number } {
  const r = rows.find((x) => x.variant === variant && x.page === page)
  return { views: r?.views ?? 0, users: r?.users ?? 0 }
}

/**
 * 화면 A/B 사용: page views by variant and kind of page over a period the reader picks (GET /api/admin/usage/page-views).
 * `from` and `to` start as the page's own period.
 */
export function PageViews({ from: from0, to: to0 }: { from: string; to: string }) {
  const [from, setFrom] = useState(from0)
  const [to, setTo] = useState(to0)
  const [rows, setRows] = useState<PageViewCount[] | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    if (!from || !to) return
    let live = true
    api.get<PageViewCount[]>(`/api/admin/usage/page-views?from=${from}&to=${to}`).then((r) => {
      if (!live) return
      setRows(r)
      setError('')
    }, (e: unknown) => live && setError(e instanceof ApiError ? e.message : '화면 A/B 사용을 불러오지 못했습니다. 새로 고쳐 보세요.'))
    return () => {
      live = false
    }
  }, [from, to])
  const total = (v: 'A' | 'B') => (rows ?? []).filter((r) => r.variant === v).reduce((n, r) => n + r.views, 0)
  return (
    <section aria-labelledby="usage-ab">
      <h3 id="usage-ab">화면 A/B 사용</h3>
      <div className="uperiod">
        <label><span className="ilabel">시작</span><input type="date" className="inp" value={from} max={to} onChange={(e) => setFrom(e.target.value)} /></label>
        <label><span className="ilabel">끝</span><input type="date" className="inp" value={to} min={from} onChange={(e) => setTo(e.target.value)} /></label>
      </div>
      {error && <ErrorNote>{error}</ErrorNote>}
      {rows && (
        <table className="tbl utbl">
          <caption className="sr">화면 종류별 열람 수와 사람 수</caption>
          <thead><tr><th>화면 종류</th><th>A 열람</th><th>A 사람</th><th>B 열람</th><th>B 사람</th></tr></thead>
          <tbody>
            {PAGES.map(([page, label]) => {
              const a = cell(rows, 'A', page)
              const b = cell(rows, 'B', page)
              return <tr key={page}><th scope="row">{label}</th><td>{a.views}</td><td>{a.users}</td><td>{b.views}</td><td>{b.users}</td></tr>
            })}
            <tr><th scope="row">합계</th><td>{total('A')}</td><td /><td>{total('B')}</td><td /></tr>
          </tbody>
        </table>
      )}
    </section>
  )
}
