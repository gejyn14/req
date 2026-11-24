import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useParams } from 'react-router'
import { api } from '../api/http'
import type { ResolvedTemplate, SessionUser } from '../api/types'
import { useAuth } from '../auth/AuthContext'
import { useBiz } from '../biz/BizContext'
import { AddColumnDialog } from '../grid/AddColumnDialog'
import { makeCellContext } from '../grid/cells'
import { ColumnMenu, type AddColumn } from '../grid/ColumnMenu'
import { buildColumns, ROW_NUM, type ColumnDef } from '../grid/columns'
import type { GridList } from '../grid/actions'
import { Grid, type GridHandle } from '../grid/Grid'
import type { HeaderControls } from '../grid/HeaderRow'
import { usePins } from '../grid/pins'
import { useListView } from '../grid/useListView'
import { ViewPicker } from '../grid/ViewPicker'
import {
  applyView, createRowsMemo, moveColumn, resizeColumn, splitRows, toggleRowLines, toggleSort, type ViewState,
} from '../grid/viewModel'
import { loadSystems, loadUsers } from '../lookups'
import { loadMeta, type Meta } from '../meta'
import { ListStore, type ListSnapshot } from '../sync/ListStore'
import { useNotify, useSync, useSyncStatus } from '../sync/SyncContext'

const EMPTY: ListSnapshot = {
  items: [], byId: new Map(), links: [], pending: new Map(), rejected: new Map(), templateVersion: 0, loaded: false,
  live: false, error: null, notice: null, commentCounts: {}, attachmentCounts: {},
}
const noSubscribe = () => () => {}
const emptySnapshot = () => EMPTY
const NOTICE_MS = 6000

/** Names for the ids in 담당자, USER and 현행 시스템 cells (shared, loaded once per page). */
function useLookups(projectId: number | undefined) {
  const [users, setUsers] = useState<Map<number, string>>(() => new Map())
  const [systems, setSystems] = useState<Map<number, string>>(() => new Map())
  useEffect(() => {
    let live = true
    loadUsers().then((list) => live && setUsers(new Map(list.map((u) => [u.id, u.displayName]))), () => {})
    return () => {
      live = false
    }
  }, [])
  useEffect(() => {
    if (projectId === undefined) return
    let live = true
    loadSystems(projectId).then((list) => live && setSystems(new Map(list.map((x) => [x.id, x.name]))), () => {})
    return () => {
      live = false
    }
  }, [projectId])
  return { users, systems }
}

/** Who may add columns to the selected 업무: ADMIN, and a BA of that 업무. */
function addColumnFor(user: SessionUser | null | undefined, bizId: number | null): AddColumn {
  if (!user || (user.role !== 'ADMIN' && user.role !== 'BA')) return null
  if (bizId === null) return { allowed: false, reason: '업무를 선택하면 열을 추가할 수 있습니다' }
  if (user.role === 'BA' && !user.bizIds.includes(bizId)) return { allowed: false, reason: '이 업무의 BA만 열을 추가할 수 있습니다' }
  return { allowed: true }
}

const canManageBiz = (user: SessionUser | null | undefined, bizId: number) =>
  !!user && (user.role === 'ADMIN' || (user.role === 'BA' && user.bizIds.includes(bizId)))

/** /lists/:type — one item type's live list in the grid, under the view (columns, sort, filters, groups) chosen. */
export function ListPage() {
  const { type = '' } = useParams()
  const { user } = useAuth()
  const { project, bizId, bizList } = useBiz()
  const socket = useSync()
  const status = useSyncStatus(socket)
  const [meta, setMeta] = useState<Meta | null>(null)
  const [metaFailed, setMetaFailed] = useState(false)
  useEffect(() => {
    loadMeta().then(setMeta, () => setMetaFailed(true))
  }, [])
  const typeMeta = meta?.itemTypes.find((t) => t.code === type)
  const projectId = project?.id

  const [store, setStore] = useState<ListStore | null>(null)
  useEffect(() => {
    if (projectId === undefined || !socket || !typeMeta) return
    const s = new ListStore({ project: projectId, type: typeMeta.code, socket, api })
    setStore(s)
    void s.load()
    return () => {
      s.dispose()
      setStore(null)
    }
  }, [projectId, socket, typeMeta])
  const snap = useSyncExternalStore(store?.subscribe ?? noSubscribe, store?.getSnapshot ?? emptySnapshot)

  // The template follows the 업무 choice, and is fetched again when a `template` push raises templateVersion.
  const [template, setTemplate] = useState<ResolvedTemplate | null>(null)
  const [templateTick, setTemplateTick] = useState(0)
  useEffect(() => {
    if (projectId === undefined || !typeMeta) return
    let live = true
    api.get<ResolvedTemplate>(`/api/projects/${projectId}/templates/${typeMeta.code}?biz=${bizId ?? ''}`)
      .then((t) => live && setTemplate(t), () => {})
    return () => {
      live = false
    }
  }, [projectId, typeMeta, bizId, templateTick])
  const refetchedFor = useRef(0)
  useEffect(() => {
    const v = snap.templateVersion
    if (!template || !snap.loaded || v <= template.version || refetchedFor.current >= v) return
    refetchedFor.current = v
    setTemplateTick((n) => n + 1)
  }, [template, snap.loaded, snap.templateVersion])

  const columns = useMemo(
    () => (meta && template && template.type === type ? buildColumns(meta, template, type, bizId) : null),
    [meta, template, type, bizId],
  )
  const { users, systems } = useLookups(projectId)
  const ctx = useMemo(
    () => meta && typeMeta
      ? makeCellContext({ kind: typeMeta.kind, meta, links: snap.links, bizList, users, systems, attachmentCounts: snap.attachmentCounts, commentCounts: snap.commentCounts })
      : null,
    [meta, typeMeta, snap.links, bizList, users, systems, snap.attachmentCounts, snap.commentCounts],
  )
  // Rows created here: after the active row, under the selected 업무 (a child list's rows take their parent's).
  const list = useMemo<GridList | null>(
    () => typeMeta ? { type: typeMeta.code, parent: null, child: typeMeta.kind === 'CHILD', bizId } : null,
    [typeMeta, bizId],
  )
  const notify = useNotify()
  const grid = useRef<GridHandle>(null)

  // The view: columns as the user arranged them, and the rows it filters, sorts and groups (kept while only other
  // cells change, so a live edit elsewhere does not reorder the list). Rows created here stay where they were added,
  // whatever the filters and sort say, until the view or the 업무 changes (pins.ts).
  const lv = useListView(type)
  const { view, setView } = lv
  const shown = useMemo(() => (columns ? applyView(columns, view) : null), [columns, view])
  const { pins, pin } = usePins(store, [view.sort, view.filters, view.groupBy, lv.viewId, bizId, type])
  const rowsMemo = useState(createRowsMemo)[0]
  const rctx = useMemo(() => (ctx ? { cells: ctx, bizId, pinned: pins } : null), [ctx, bizId, pins])
  const viewRows = columns && rctx ? rowsMemo(snap.items, view, columns, rctx) : null
  const split = useMemo(() => (viewRows ? splitRows(viewRows) : null), [viewRows])
  const [menu, setMenu] = useState<{ key: string; anchor: DOMRect } | null>(null)
  const [dialog, setDialog] = useState<{ fieldKey: string | null } | null>(null)
  const header = useMemo<HeaderControls | undefined>(() => columns ? {
    sort: view.sort,
    filters: view.filters,
    groupBy: view.groupBy,
    onResize: (key, width) => setView((v) => resizeColumn(v, columns, key, width)),
    onReorder: (key, before) => setView((v) => moveColumn(v, columns, key, before)),
    onSort: (key, additive) => setView((v) => toggleSort(v, key, additive)),
    onMenu: (key, anchor) => setMenu({ key, anchor }),
  } : undefined, [columns, view.sort, view.filters, view.groupBy, setView])
  const closeMenu = () => {
    setMenu(null)
    grid.current?.focus()
  }
  const biz = bizList.find((b) => b.id === bizId) ?? null

  const [noticeShown, setNoticeShown] = useState<number | null>(null)
  useEffect(() => {
    if (!snap.notice) return
    setNoticeShown(snap.notice.at)
    const t = setTimeout(() => setNoticeShown(null), NOTICE_MS)
    return () => clearTimeout(t)
  }, [snap.notice])

  if (metaFailed) return <p className="error" role="alert">메타 정보를 불러오지 못했습니다.</p>
  if (!meta) return null
  if (!typeMeta) return <p className="meta">알 수 없는 목록입니다: {type}</p>

  return (
    <section className="listpage" aria-label={typeMeta.label} data-live={snap.live}>
      <header className="listhead">
        <h2>{typeMeta.label}</h2>
        {snap.loaded && (
          <span className="meta" aria-label="건수">
            {split && split.items.length !== snap.items.length ? `${split.items.length.toLocaleString('ko-KR')} / ` : ''}
            {snap.items.length.toLocaleString('ko-KR')}건
          </span>
        )}
        {projectId !== undefined && user && (
          <ViewPicker key={typeMeta.code} projectId={projectId} type={typeMeta.code} user={user} biz={biz} bizList={bizList} viewId={lv.viewId}
            view={view} onPick={lv.pick} notify={notify} />
        )}
        <div className="grow" />
        <button type="button" className="btn" aria-pressed={view.rowLines === 3} title="한 줄 / 세 줄"
          onClick={() => setView(toggleRowLines)}>줄 높이</button>
        {snap.loaded && store && <button type="button" className="btn" onClick={() => grid.current?.insertRow()}>행 추가</button>}
        {status.state !== 'open' && (
          <span className="connstate" role="status">{status.state === 'connecting' ? '연결 중…' : '연결 끊김 · 다시 연결하는 중…'}</span>
        )}
      </header>
      {snap.error && <p className="error" role="alert">{snap.error}</p>}
      {snap.notice && noticeShown === snap.notice.at && <p className="error" role="status">{snap.notice.message}</p>}
      {!snap.loaded || !columns || !shown || !split || !ctx || !store || !list ? (
        <p className="meta">목록을 불러오는 중…</p>
      ) : (
        <Grid key={type} ref={grid} label={typeMeta.label} columns={shown.columns} frozen={shown.frozen} rows={split.items}
          groups={split.groups} pending={snap.pending} rejected={snap.rejected} ctx={ctx} store={store} list={list}
          sorted={view.sort.length > 0 || view.groupBy != null} rowLines={view.rowLines} header={header} onCreated={pin} notify={notify} />
      )}
      {menu && columns && shown && ctx && (
        <OpenColumnMenu menu={menu} columns={columns} shown={shown.columns} frozen={shown.frozen} view={view} items={snap.items}
          ctx={ctx} user={user} bizId={bizId} onView={(v) => setView(() => v)} onClose={closeMenu}
          onAdd={() => setDialog({ fieldKey: null })} onEdit={(key) => setDialog({ fieldKey: key })} />
      )}
      {dialog && biz && projectId !== undefined && (
        <AddColumnDialog projectId={projectId} type={typeMeta.code} biz={biz}
          field={dialog.fieldKey ? template?.fields.find((f) => f.key === dialog.fieldKey) : undefined}
          onClose={() => {
            setDialog(null)
            grid.current?.focus()
          }}
          onDone={(text) => {
            setDialog(null)
            setTemplateTick((n) => n + 1)
            notify(text)
            grid.current?.focus()
          }} />
      )}
    </section>
  )
}

/** The column menu for the header it was opened from, with what this user may do to the column. */
function OpenColumnMenu({ menu, columns, shown, frozen, view, items, ctx, user, bizId, onView, onClose, onAdd, onEdit }: {
  menu: { key: string; anchor: DOMRect }
  columns: ColumnDef[]
  shown: ColumnDef[]
  frozen: number
  view: ViewState
  items: Parameters<typeof ColumnMenu>[0]['items']
  ctx: Parameters<typeof ColumnMenu>[0]['cells']
  user: SessionUser | null | undefined
  bizId: number | null
  onView: (v: ViewState) => void
  onClose: () => void
  onAdd: () => void
  onEdit: (fieldKey: string) => void
}) {
  const col = columns.find((c) => c.key === menu.key)
  const data = shown.filter((c) => c.key !== ROW_NUM)
  if (!col) return null
  const editable = col.kind === 'field' && col.bizId != null && col.bizId === bizId && canManageBiz(user, col.bizId)
  return (
    <ColumnMenu col={col} anchor={menu.anchor} view={view} base={columns} shownIndex={data.findIndex((c) => c.key === col.key)}
      frozen={frozen} items={items} cells={ctx} onView={onView} addColumn={addColumnFor(user, bizId)}
      onAddColumn={() => {
        onClose()
        onAdd()
      }}
      onEditColumn={editable ? () => {
        onClose()
        onEdit(col.key.slice('fields.'.length))
      } : undefined}
      onClose={onClose} />
  )
}
