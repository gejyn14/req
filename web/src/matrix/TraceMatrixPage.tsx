import { useCallback, useEffect, useMemo, useState } from 'react'
import { useAddressParams } from '../address'
import { api, ApiError } from '../api/http'
import type { SessionUser, TraceMatrixView } from '../api/types'
import { useAuth } from '../auth/AuthContext'
import { useBiz } from '../biz/BizContext'
import { indented } from '../biz/tree'
import { tab as asTab, Tablist } from '../ui/Tablist'
import { HelpMark } from '../help/HelpLink'
import { loadSystems, systemsShown, type SystemRef } from '../lookups'
import { loadMeta, type Meta } from '../meta'
import { fileNameOf } from '../pages/exportList'
import { canSetAside } from '../permissions'
import { platform } from '../platform'
import { useNotify } from '../sync/SyncContext'
import { seoulText } from '../time'
import { ErrorNote } from '../ui/State'
import { filterGaps, filterNotApplicable, filterRows, ORIGINS, readFilter, undocumentedByBiz, writeFilter, type MatrixFilter } from './filter'
import { LinkDialog, SetAsideDialog, UndoDialog } from './GapDialogs'
import { afterAction, bizOf, IT_WITHOUT_DELIVERABLE, NEW_WITHOUT_REQ, SETS_ASIDE, type GapAction } from './gapList'
import { GapTable } from './GapTable'
import { MatrixTable } from './MatrixTable'

const UNDOCUMENTED = 'UNDOCUMENTED'

/** Who works the 누락 here: the BAs and ADMIN. Linking still needs the right to edit an end, and 해당 없음 {@link canSetAside}. */
const acts = (u: SessionUser | null | undefined): u is SessionUser => u?.role === 'ADMIN' || u?.role === 'BA'

/** The action a dialog is open for, on the items of the list `gap` chosen when it opened. */
interface Asking {
  kind: GapAction['kind']
  gap: string
  ids: number[]
  clear: () => void
}

const count = (n: number) => `${n.toLocaleString('ko-KR')}건`

/**
 * /trace-matrix: the project's 요구사항추적표, built by the server for the whole project and filtered here. Everything the
 * page shows is in its URL: the filters (biz, system, origin), the tab (tab=gaps for 누락 점검), the gap kind (gap) and,
 * under 요구사항 없는 신규 항목 and 산출물 없는 IT 요건, that list's 해당 없음 (na=1). A BA chooses rows of 요구사항 없는 신규
 * 항목 and links them to one BA 요구사항 or IT 요건, or sets rows of either list aside as 해당 없음, in one request each; the
 * list then drops them at once and the matrix is built again.
 */
export function TraceMatrixPage() {
  const { project, bizList } = useBiz()
  const { user } = useAuth()
  const [params, write] = useAddressParams()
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
      (e: unknown) => live && setError(e instanceof ApiError ? e.message : '요구사항추적표를 불러오지 못했습니다. 새로 고쳐 보세요.'),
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
  const setAside = useMemo(() => view && filterNotApplicable(view, { bizId, systemId, origin }), [view, bizId, systemId, origin])
  const tab = params.get('tab') === 'gaps' ? 'gaps' : 'matrix'
  const gap = gaps?.find((g) => g.gap === params.get('gap')) ?? gaps?.[0]
  const isNew = gap?.gap === NEW_WITHOUT_REQ
  const asides = gap !== undefined && SETS_ASIDE.has(gap.gap)
  const na = asides && params.get('na') === '1'
  /** The 해당 없음 of one list. */
  const asideOf = useCallback((g: string) => (setAside ?? []).filter((n) => n.gap === g), [setAside])
  const here = useMemo(() => (gap ? asideOf(gap.gap) : []), [gap, asideOf])
  const hereById = useMemo(() => new Map(here.map((n) => [n.id, n])), [here])
  const [asking, setAsking] = useState<Asking | null>(null)

  const setFilter = (f: Partial<MatrixFilter>) => write((p) => writeFilter(p, { ...readFilter(p), ...f }), { replace: true })
  const setParam = (key: string, value: string) => write((p) => {
    if (value === '') p.delete(key)
    else p.set(key, value)
    return p
  }, { replace: true })
  const bizName = (id: number | null) => (id === null ? '업무 없음' : bizList.find((b) => b.id === id)?.name ?? '')
  const typeLabel = (type: string) => meta?.itemTypes.find((t) => t.code === type)?.label ?? type
  const firstRows = useCallback(() => {
    if (performance.getEntriesByName('matrix:first-rows').length === 0) {
      requestAnimationFrame(() => setTimeout(() => performance.mark('matrix:first-rows'), 0))
    }
  }, [])

  /** The file holds what the page shows: the server writes these rows and gap items from a fresh build, in this order. */
  const exportShown = async () => {
    if (projectId === undefined || !rows || !gaps || !setAside) return
    setExporting(true)
    try {
      const { blob, disposition } = await api.postFile(`/api/projects/${projectId}/trace-matrix/export`, {
        rows: rows.map((r) => ({ biz: r.biz, req: r.req })),
        gaps: Object.fromEntries(gaps.map((g) => [g.gap, g.ids])),
        filter,
        notApplicable: setAside.map((n) => n.id),
      })
      await platform.saveFile(fileNameOf(disposition, '요구사항추적표.xlsx'), blob)
    } catch (e) {
      notify(e instanceof Error && e.message ? e.message : '내보내지 못했습니다. 잠시 뒤 다시 해 보세요.')
    } finally {
      setExporting(false)
    }
  }

  /** Runs the action; on success the list drops the items at once and the matrix is built again. Null, or why not. */
  const run = async (a: GapAction, done: string): Promise<string | null> => {
    if (projectId === undefined || !user) return '로그인 정보를 불러오는 중입니다.'
    try {
      if (a.kind === 'link') await api.post(`/api/projects/${projectId}/gaps/link`, { reqId: a.reqId, itemIds: a.ids })
      else if (a.kind === 'setAside') await api.post(`/api/projects/${projectId}/not-applicable`, { itemIds: a.ids, reason: a.reason })
      else await api.post(`/api/projects/${projectId}/not-applicable/undo`, { itemIds: a.ids })
    } catch (e) {
      return e instanceof ApiError ? e.message : '처리하지 못했습니다. 잠시 뒤 다시 해 보세요.'
    }
    setView((v) => v && afterAction(v, a, user.displayName, new Date().toISOString()))
    asking?.clear()
    notify(done)
    setTick((n) => n + 1)
    return null
  }
  /** How many of the chosen items the user may not set aside or bring back: those of another 업무. */
  const notMine = (ids: number[]) => (view && acts(user) ? ids.filter((id) => !canSetAside(user, bizOf(id, view.items))).length : 0)
  const keptKey = `${projectId}|${gap?.gap}|${na ? 'na' : ''}|${bizId ?? ''}|${systemId ?? ''}`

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
        <form className="mfilters" role="search" aria-label="요구사항추적표 필터" onSubmit={(e) => e.preventDefault()}>
          <label>업무
            <select className="sel sm" value={choice(bizId)} onChange={(e) => setFilter({ bizId: picked(e.target.value) })}>
              <option value="">전체</option>
              {bizList.map((b) => <option key={b.id} value={b.id}>{indented(bizList, b)}</option>)}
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
      {error && <ErrorNote>{error}</ErrorNote>}
      {!view || !rows || !gaps ? (!error && <p className="meta">요구사항추적표를 만드는 중…</p>) : (
        <>
          <Tablist label="요구사항추적표 보기" after={<HelpMark at="matrix-gaps" what="누락 점검" />}>
            <button type="button" {...asTab(tab === 'matrix')} className={tab === 'matrix' ? 'on' : undefined}
              onClick={() => setParam('tab', 'matrix')}>
              요구사항추적표 <span className="tcount" aria-label="행 수">{number(rows.length)}</span>
            </button>
            <button type="button" {...asTab(tab === 'gaps')} className={tab === 'gaps' ? 'on' : undefined}
              onClick={() => setParam('tab', 'gaps')}>
              누락 점검
            </button>
          </Tablist>
          {tab === 'matrix' ? (
            <MatrixTable key={`${view.at}|${bizId}|${systemId}|${origin}`} view={view} rows={rows} onDrawn={firstRows}
              keptKey={`${projectId}|matrix|${bizId ?? ''}|${systemId ?? ''}|${origin ?? ''}`} />
          ) : (
            <div className="gappanel">
              <Tablist label="누락 종류">
                {gaps.map((g) => (
                  <button key={g.gap} type="button" {...asTab(g === gap)} className={g === gap ? 'on' : undefined}
                    onClick={() => setParam('gap', g.gap)}>
                    {g.label} <span className="tcount">{number(g.ids.length)}</span>
                    {SETS_ASIDE.has(g.gap) && asideOf(g.gap).length > 0 && <span className="tna"> 해당 없음 {number(asideOf(g.gap).length)}</span>}
                  </button>
                ))}
              </Tablist>
              {asides && gap && (
                <div className="segmented gapview" role="group" aria-label="누락과 해당 없음">
                  <button type="button" className="btn sm" aria-pressed={!na} onClick={() => setParam('na', '')}>
                    누락 {number(gap.ids.length)}
                  </button>
                  <button type="button" className="btn sm" aria-pressed={na} onClick={() => setParam('na', '1')}
                    title={isNew ? '요구사항이 필요 없다고 뺀 항목과 그 사유' : '산출물이 필요 없다고 뺀 IT 요건과 그 사유'}>
                    해당 없음 {number(here.length)}
                  </button>
                </div>
              )}
              {gap?.gap === UNDOCUMENTED && gap.ids.length > 0 && (
                <ul className="bizcounts" aria-label={`업무별 ${gap.label}`}>
                  {[...undocumentedByBiz(gap.ids, view.items)].map(([biz, n]) => <li key={biz ?? 0}>{bizName(biz)} {number(n)}</li>)}
                </ul>
              )}
              {gap && (
                <GapTable key={keptKey} keptKey={keptKey} label={na ? '해당 없음' : gap.label} ids={na ? here.map((n) => n.id) : gap.ids}
                  items={view.items} typeLabel={typeLabel} bizName={bizName} setAside={na ? hereById : undefined}
                  actions={asides && acts(user) ? (chosen, clear) => {
                    const none = chosen.length === 0
                    const blocked = notMine(chosen)
                    const why = blocked > 0 ? `고른 항목 중 ${count(blocked)}은 내 업무가 아닙니다.` : undefined
                    const ask = (kind: GapAction['kind']) => setAsking({ kind, gap: gap.gap, ids: chosen, clear })
                    return na ? (
                      <button type="button" className="btn sm" disabled={none || blocked > 0} title={why} onClick={() => ask('undo')}>
                        누락으로 되돌리기
                      </button>
                    ) : (
                      <>
                        {isNew && <button type="button" className="btn sm primary" disabled={none} onClick={() => ask('link')}>요구사항에 연결</button>}
                        <button type="button" className="btn sm" disabled={none || blocked > 0} title={why} onClick={() => ask('setAside')}>
                          해당 없음
                        </button>
                        {why && <span className="meta">{why} 해당 없음은 그 업무의 BA가 정합니다.</span>}
                      </>
                    )
                  } : undefined} />
              )}
            </div>
          )}
        </>
      )}
      {asking && projectId !== undefined && (
        asking.kind === 'link' ? (
          <LinkDialog projectId={projectId} n={asking.ids.length} onClose={() => setAsking(null)}
            onLink={(req) => run({ kind: 'link', reqId: req.id, ids: asking.ids }, `${count(asking.ids.length)}을 ${req.code}에 연결했습니다.`)} />
        ) : asking.kind === 'setAside' ? (
          <SetAsideDialog n={asking.ids.length} what={asking.gap === IT_WITHOUT_DELIVERABLE ? '산출물' : '요구사항'} onClose={() => setAsking(null)}
            onSetAside={(reason) => run({ kind: 'setAside', gap: asking.gap, reason, ids: asking.ids }, `${count(asking.ids.length)}을 해당 없음으로 뺐습니다.`)} />
        ) : (
          <UndoDialog n={asking.ids.length} onClose={() => setAsking(null)}
            onUndo={() => run({ kind: 'undo', ids: asking.ids }, `${count(asking.ids.length)}을 누락으로 되돌렸습니다.`)} />
        )
      )}
    </section>
  )
}
