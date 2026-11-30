import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { api, ApiError } from '../api/http'
import { resolveLinks } from '../api/links'
import type { ResolvedTemplate } from '../api/types'
import { useBiz } from '../biz/BizContext'
import { BizTreeFilter } from '../biz/BizTree'
import type { GridList } from '../grid/actions'
import { ColumnMenu } from '../grid/ColumnMenu'
import { buildColumns, ROW_NUM } from '../grid/columns'
import { Grid, type GridHandle } from '../grid/Grid'
import type { HeaderControls } from '../grid/HeaderRow'
import { createRowsMemo, DEFAULT_VIEW, moveColumn, resizeColumn, splitRows, toggleSort, type ViewState } from '../grid/viewModel'
import { systemsShown } from '../lookups'
import { loadMeta, type Meta } from '../meta'
import { exportList } from '../pages/exportList'
import { platform } from '../platform'
import { useNotify } from '../sync/SyncContext'
import { seoulText } from '../time'
import { ErrorNote, Loading } from '../ui/State'
import { baselineBiz, baselineDocumentPage, baselineItemsPath, baselineTemplatePath, type BaselineList } from './api'
import { BaselineCompare } from './BaselineCompare'
import { FROZEN_RIGHTS, frozenColumns, frozenContext, frozenStore } from './FrozenStore'
import { CompareBar, CompareToggle, useCompared, useListCompare } from './ListCompare'
import './baseline.css'
import { NotFound } from '../ui/NotFound'

const NO_CELLS = new Map()
const NOT_SAVING = () => Promise.resolve()

/**
 * /baselines/:bid/lists/:type — one type's list as a baseline holds it: read only, with the names and the template it
 * was taken with, under a view of its own (sort, filter, group). Mod+Enter on a row compares it with the item now, and
 * opens its document as kept. 기준선 비교 marks what changed since, or against another baseline.
 */
export function BaselineListPage() {
  const { bid = '', type = '' } = useParams()
  const baselineId = Number(bid)
  const navigate = useNavigate()
  const { project, bizId, bizIn } = useBiz()
  const projectId = project?.id
  const notify = useNotify()
  const [meta, setMeta] = useState<Meta | null>(null)
  useEffect(() => {
    loadMeta().then(setMeta, () => {})
  }, [])
  const typeMeta = meta?.itemTypes.find((t) => t.code === type)

  const [data, setData] = useState<BaselineList | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    if (projectId === undefined || !typeMeta) return
    let live = true
    setData(null)
    setError('')
    api.get<BaselineList>(baselineItemsPath(projectId, baselineId, typeMeta.code)).then(
      (d) => live && setData(d),
      (e) => live && setError(e instanceof ApiError ? e.message : '기준선 목록을 불러오지 못했습니다. 새로 고쳐 보세요.'),
    )
    return () => {
      live = false
    }
  }, [projectId, baselineId, typeMeta])

  const [template, setTemplate] = useState<ResolvedTemplate | null>(null)
  useEffect(() => {
    if (projectId === undefined || !typeMeta) return
    let live = true
    api.get<ResolvedTemplate>(baselineTemplatePath(projectId, baselineId, typeMeta.code, bizId)).then((t) => live && setTemplate(t), () => {})
    return () => {
      live = false
    }
  }, [projectId, baselineId, typeMeta, bizId])

  // 현행 시스템 as the project had them when the baseline was taken.
  const withSystem = data ? systemsShown(Object.keys(data.names.systems).length) : null
  const columns = useMemo(
    () => (meta && template && template.type === type && withSystem !== null
      ? frozenColumns(buildColumns(meta, template, type, bizId, { system: withSystem })) : null),
    [meta, template, type, bizId, withSystem],
  )
  const ctx = useMemo(
    () => (meta && typeMeta && data ? frozenContext(meta, typeMeta.kind, { ...data, links: resolveLinks(data.links, data.ends) }) : null),
    [meta, typeMeta, data],
  )
  const store = useMemo(() => (data ? frozenStore(data.items) : null), [data])
  const list = useMemo<GridList | null>(
    () => (typeMeta ? { type: typeMeta.code, parent: null, child: typeMeta.kind === 'CHILD', bizId } : null),
    [typeMeta, bizId],
  )

  const [view, setView] = useState<ViewState>(DEFAULT_VIEW)
  useEffect(() => setView(DEFAULT_VIEW), [type])
  const compare = useListCompare(projectId, typeMeta?.code, baselineId, null)
  const childLabel = meta?.itemTypes.find((t) => t.parent === type)?.label ?? null
  const cmp = useCompared(compare, { columns, view, items: data?.items ?? null, cells: ctx, rights: FROZEN_RIGHTS, childLabel })
  const shown = cmp.shown
  const rowsMemo = useState(createRowsMemo)[0]
  const rctx = useMemo(() => (cmp.ctx ? { cells: cmp.ctx, bizId, bizIn } : null), [cmp.ctx, bizId, bizIn])
  const rows = cmp.rows && cmp.listColumns && rctx ? rowsMemo(cmp.rows, cmp.listView, cmp.listColumns, rctx) : null
  const split = useMemo(() => (rows ? splitRows(rows) : null), [rows])

  const grid = useRef<GridHandle>(null)
  const [menu, setMenu] = useState<{ key: string; anchor: DOMRect } | null>(null)
  const header = useMemo<HeaderControls | undefined>(() => columns ? {
    sort: view.sort,
    filters: view.filters,
    groupBy: view.groupBy,
    onResize: (key, width) => setView((v) => resizeColumn(v, columns, key, width)),
    onReorder: (key, before) => setView((v) => moveColumn(v, columns, key, before)),
    onSort: (key, additive) => setView((v) => toggleSort(v, key, additive)),
    onMenu: (key, anchor) => setMenu({ key, anchor }),
  } : undefined, [columns, view.sort, view.filters, view.groupBy])
  const [comparing, setComparing] = useState<number | null>(null)
  const [exporting, setExporting] = useState<string | null>(null)

  if (!meta) return null
  if (!typeMeta) return <NotFound />
  const baseline = data?.baseline
  const menuCol = menu && columns?.find((c) => c.key === menu.key)
  const compared = comparing !== null ? cmp.rows?.find((i) => i.id === comparing) : undefined

  return (
    <div className="listwrap">
    <BizTreeFilter />
    <section className="listpage frozen" aria-label={`${typeMeta.label} (기준선)`}>
      <header className="listhead frozenbar">
        <h2>{typeMeta.label}</h2>
        {baseline && <span className="pill" title={`${baseline.createdBy.name} · ${seoulText(baseline.createdAt)}`}>기준선 · {baseline.name}</span>}
        {baseline?.biz && <span className="meta" aria-label="담은 업무">업무 {baselineBiz(baseline)}만 담았습니다</span>}
        {split && data && (
          <span className="meta" aria-label="건수">
            {split.items.length !== (cmp.rows ?? data.items).length ? `${split.items.length.toLocaleString('ko-KR')} / ` : ''}
            {data.items.length.toLocaleString('ko-KR')}건 · 읽기 전용
          </span>
        )}
        <select className="inp" aria-label="목록" value={type} onChange={(e) => navigate(`/baselines/${baselineId}/lists/${e.target.value}`)}>
          {meta.itemTypes.map((t) => <option key={t.code} value={t.code}>{t.label}</option>)}
        </select>
        <div className="grow" />
        {data && <CompareToggle compare={compare} />}
        <Link className="btn" to="/baselines">기준선 목록</Link>
        <Link className="btn" to={`/lists/${typeMeta.code}`}>현재 목록</Link>
        {split && shown && projectId !== undefined && (
          <button type="button" className="btn" disabled={exporting !== null} title="지금 보이는 행과 열을 기준선의 이름으로 엑셀 파일에" onClick={() => void exportList({
            projectId, type: typeMeta.code, typeLabel: typeMeta.label, rows: split.items, columns: shown.columns, baselineId,
            compare: cmp.index && compare.against !== undefined ? { against: compare.against } : undefined,
            whenSaved: NOT_SAVING, unsaved: () => 0, postFile: api.postFile, saveFile: platform.saveFile, notify, progress: setExporting,
          })}>{exporting ?? '엑셀 내보내기'}</button>
        )}
      </header>
      {data && <CompareBar compare={compare} at={baselineId} />}
      {error && <ErrorNote>{error}</ErrorNote>}
      <div className="listbody">
        {!error && (!split || !shown || !cmp.ctx || !store || !list) ? (
          <Loading>목록을 불러오는 중…</Loading>
        ) : split && shown && cmp.ctx && store && list ? (
          <Grid key={`${baselineId}:${type}`} ref={grid} label={`${typeMeta.label} (기준선)`} columns={shown.columns} frozen={shown.frozen}
            rows={split.items} groups={split.groups} pending={NO_CELLS} rejected={NO_CELLS} ctx={cmp.ctx} store={store} list={list}
            rights={FROZEN_RIGHTS} sorted rowLines={view.rowLines} header={header} notify={notify}
            onOpenDetail={(id, inWindow) => (inWindow ? platform.openWindow(`/items/${id}`) : setComparing(id))} />
        ) : null}
        {compared && baseline && projectId !== undefined && (
          <aside className="detail drawer" aria-label="기준선 비교" onKeyDown={(e) => {
            if (e.key !== 'Escape') return
            setComparing(null)
            grid.current?.focus()
          }}>
            <header className="dhead">
              <div className="dtitle">
                <h3><span className="tcode">{compared.code}</span>{compared.name && <span className="dname">{compared.name}</span>}</h3>
              </div>
              {template?.document && data?.items.some((i) => i.id === compared.id) && (
                <Link className="btn sm" to={baselineDocumentPage(baselineId, compared.id)}>문서 보기</Link>
              )}
              <button type="button" className="btn sm" onClick={() => {
                setComparing(null)
                grid.current?.focus()
              }}>닫기</button>
            </header>
            <div className="dbody">
              <BaselineCompare key={compared.id} itemId={compared.id} projectId={projectId} meta={meta} baselines={[baseline]} />
            </div>
          </aside>
        )}
      </div>
      {menu && menuCol && columns && shown && ctx && data && (
        <ColumnMenu col={menuCol} anchor={menu.anchor} view={view} base={columns}
          shownIndex={shown.columns.filter((c) => c.key !== ROW_NUM).findIndex((c) => c.key === menuCol.key)} frozen={shown.frozen}
          items={data.items} cells={ctx} onView={(v) => setView(v)} addColumn={null} onAddColumn={() => {}}
          onClose={() => {
            setMenu(null)
            grid.current?.focus()
          }} />
      )}
    </section>
    </div>
  )
}
