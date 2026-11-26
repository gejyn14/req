import { useCallback, useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router'
import { api, ApiError } from '../api/http'
import type { TraceMatrixView } from '../api/types'
import { useBiz } from '../biz/BizContext'
import { HelpMark } from '../help/HelpLink'
import { loadSystems, systemsShown, type SystemRef } from '../lookups'
import { loadMeta, type Meta } from '../meta'
import { fileNameOf } from '../pages/exportList'
import { platform } from '../platform'
import { useNotify } from '../sync/SyncContext'
import { seoulText } from '../time'
import { filterGaps, filterRows, ORIGINS, readFilter, undocumentedByBiz, writeFilter, type MatrixFilter } from './filter'
import { GapTable, MatrixTable } from './MatrixTable'

const UNDOCUMENTED = 'UNDOCUMENTED'

/**
 * /trace-matrix: the project's 요구사항추적표, built by the server for the whole project and filtered here. Everything the
 * page shows is in its URL: the filters (biz, system, origin), the tab (tab=gaps for 누락 점검) and the gap kind (gap).
 */
export function TraceMatrixPage() {
  const { project, bizList } = useBiz()
  const [params, setParams] = useSearchParams()
  const [view, setView] = useState<TraceMatrixView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [tick, setTick] = useState(0)
  const [meta, setMeta] = useState<Meta | null>(null)
  const [systems, setSystems] = useState<SystemRef[]>([])
  const [exporting, setExporting] = useState(false)
  const notify = useNotify()

  const projectId = project?.id
  useEffect(() => {
    if (projectId === undefined) return
    let live = true
    setLoading(true)
    api.get<TraceMatrixView>(`/api/projects/${projectId}/trace-matrix`).then(
      (v) => {
        if (!live) return
        setView(v)
        setError(null)
      },
      (e: unknown) => live && setError(e instanceof ApiError ? e.message : '추적표를 불러오지 못했습니다.'),
    ).finally(() => live && setLoading(false))
    return () => {
      live = false
    }
  }, [projectId, tick])
  useEffect(() => {
    loadMeta().then(setMeta, () => {})
  }, [])
  useEffect(() => {
    if (projectId !== undefined) loadSystems(projectId).then(setSystems, () => {})
  }, [projectId])

  const filter = readFilter(params)
  const { bizId, systemId, origin } = filter
  const rows = useMemo(() => view && filterRows(view, { bizId, systemId, origin }), [view, bizId, systemId, origin])
  const gaps = useMemo(() => view && filterGaps(view, { bizId, systemId, origin }), [view, bizId, systemId, origin])
  const tab = params.get('tab') === 'gaps' ? 'gaps' : 'matrix'
  const gap = gaps?.find((g) => g.gap === params.get('gap')) ?? gaps?.[0]

  const set = (next: URLSearchParams) => setParams(next, { replace: true })
  const setFilter = (f: Partial<MatrixFilter>) => set(writeFilter(params, { ...filter, ...f }))
  const setParam = (key: string, value: string) => {
    const next = new URLSearchParams(params)
    next.set(key, value)
    set(next)
  }
  const bizName = (id: number | null) => (id === null ? '업무 없음' : bizList.find((b) => b.id === id)?.name ?? '')
  const typeLabel = (type: string) => meta?.itemTypes.find((t) => t.code === type)?.label ?? type
  const firstRows = useCallback(() => {
    if (performance.getEntriesByName('matrix:first-rows').length === 0) {
      requestAnimationFrame(() => setTimeout(() => performance.mark('matrix:first-rows'), 0))
    }
  }, [])

  /** The file holds what the page shows: the server writes these rows and gap items from a fresh build, in this order. */
  const exportShown = async () => {
    if (projectId === undefined || !rows || !gaps) return
    setExporting(true)
    try {
      const { blob, disposition } = await api.postFile(`/api/projects/${projectId}/trace-matrix/export`, {
        rows: rows.map((r) => ({ biz: r.biz, ba: r.ba })),
        gaps: Object.fromEntries(gaps.map((g) => [g.gap, g.ids])),
        filter,
      })
      await platform.saveFile(fileNameOf(disposition, '요구사항추적표.xlsx'), blob)
    } catch (e) {
      notify(e instanceof Error && e.message ? e.message : '내보내지 못했습니다.')
    } finally {
      setExporting(false)
    }
  }

  const number = (n: number) => n.toLocaleString('ko-KR')
  const choice = (v: number | string | null) => (v === null ? '' : String(v))
  const picked = (s: string) => (s === '' ? null : Number(s))

  return (
    <section className="page matrixpage" aria-label="요구사항추적표">
      <header className="listhead">
        <h2>요구사항추적표</h2>
        {view && <span className="meta" aria-label="기준 시각">{seoulText(view.at)} 기준</span>}
        <button type="button" className="btn sm" disabled={loading} onClick={() => setTick((n) => n + 1)}>
          {loading ? '불러오는 중…' : '새로고침'}
        </button>
        <button type="button" className="btn sm" disabled={!view || exporting} title="지금 보이는 행과 누락 목록을 엑셀 파일로"
          onClick={() => void exportShown()}>
          {exporting ? '내보내는 중…' : '엑셀 내보내기'}
        </button>
        <div className="grow" />
        <form className="mfilters" role="search" aria-label="추적표 필터" onSubmit={(e) => e.preventDefault()}>
          <label>업무
            <select className="sel sm" value={choice(bizId)} onChange={(e) => setFilter({ bizId: picked(e.target.value) })}>
              <option value="">전체</option>
              {bizList.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </label>
          {(systemsShown(systems.length) || systemId !== null) && (
            <label>현행 시스템
              <select className="sel sm" value={choice(systemId)} onChange={(e) => setFilter({ systemId: picked(e.target.value) })}>
                <option value="">전체</option>
                {systems.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </label>
          )}
          <label>구분
            <select className="sel sm" value={choice(origin)} onChange={(e) => setFilter({ origin: e.target.value || null })}>
              <option value="">전체</option>
              {ORIGINS.map((o) => <option key={o} value={o}>{o}</option>)}
            </select>
          </label>
        </form>
      </header>
      {error && <p className="error" role="alert">{error}</p>}
      {!view || !rows || !gaps ? (!error && <p className="meta">추적표를 만드는 중…</p>) : (
        <>
          <div className="dtabs" role="tablist" aria-label="추적표 보기">
            <button type="button" role="tab" aria-selected={tab === 'matrix'} className={tab === 'matrix' ? 'on' : undefined}
              onClick={() => setParam('tab', 'matrix')}>
              추적표 <span className="tcount" aria-label="행 수">{number(rows.length)}</span>
            </button>
            <button type="button" role="tab" aria-selected={tab === 'gaps'} className={tab === 'gaps' ? 'on' : undefined}
              onClick={() => setParam('tab', 'gaps')}>
              누락 점검
            </button>
            <HelpMark at="matrix-gaps" what="누락 점검" />
          </div>
          {tab === 'matrix' ? (
            <MatrixTable key={`${view.at}|${bizId}|${systemId}|${origin}`} view={view} rows={rows} onDrawn={firstRows} />
          ) : (
            <div className="gappanel">
              <div className="dtabs" role="tablist" aria-label="누락 종류">
                {gaps.map((g) => (
                  <button key={g.gap} type="button" role="tab" aria-selected={g === gap} className={g === gap ? 'on' : undefined}
                    onClick={() => setParam('gap', g.gap)}>
                    {g.label} <span className="tcount">{number(g.ids.length)}</span>
                  </button>
                ))}
              </div>
              {gap?.gap === UNDOCUMENTED && gap.ids.length > 0 && (
                <ul className="bizcounts" aria-label="업무별 문서화 미완료">
                  {[...undocumentedByBiz(gap.ids, view.items)].map(([biz, n]) => <li key={biz ?? 0}>{bizName(biz)} {number(n)}</li>)}
                </ul>
              )}
              {gap && (
                <GapTable key={`${view.at}|${gap.gap}|${bizId}|${systemId}`} gap={gap} items={view.items} typeLabel={typeLabel}
                  bizName={bizName} />
              )}
            </div>
          )}
        </>
      )}
    </section>
  )
}
