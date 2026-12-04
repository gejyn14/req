import { Plus } from 'lucide-react'
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react'
import { Link, useLocation, useParams } from 'react-router'
import { analysisApi, deletableIds, DELETE, reviewableIds } from '../analysis/api'
import { cursorBox, ProposalBar } from '../analysis/ProposalBar'
import { api, ApiError } from '../api/http'
import type { ItemDto, ItemLabel, ItemRef, ResolvedTemplate, SessionUser } from '../api/types'
import { useAuth } from '../auth/AuthContext'
import { useAddBiz, useBiz, type BizPick } from '../biz/BizContext'
import { BizTreeFilter, pickName } from '../biz/BizTree'
import { WriteButton } from '../compose/WriteButton'
import { AddColumnDialog } from '../grid/AddColumnDialog'
import { CompareBar, useCompared, useListCompare } from '../baseline/ListCompare'
import { useUsedChanges } from '../baseline/usedChanges'
import { absoluteUrl } from '../CopyLink'
import { documentPath } from '../docview/api'
import { ConfirmDialog } from '../ui/Dialog'
import { makeCellContext, refIds, withAnalysis, withAttachments, withChanges, withComments, withImpact, withNeed, withUsedChanges } from '../grid/cells'
import type { ChoiceAdd } from '../grid/CellEditor'
import { addColumnScope, canEditColumn, columnApi } from '../grid/columnEdit'
import type { ColumnEdit } from '../grid/ColumnEditor'
import { ColumnMenu, type AddColumn } from '../grid/ColumnMenu'
import { NewColumn } from '../grid/NewColumn'
import { AI_COUNT, buildColumns, ROW_NUM, USED_BY_TYPE, withUsedColumn, type ColumnDef } from '../grid/columns'
import type { GridList } from '../grid/actions'
import { Grid, type GridCursor, type GridHandle } from '../grid/Grid'
import type { HeaderControls } from '../grid/HeaderRow'
import { rowNumWidth } from '../grid/layout'
import { usePins } from '../grid/pins'
import type { PresenceMark } from '../grid/PresenceLayer'
import { bizPart, countLabel, rowsBesides } from '../grid/listCount'
import { LinkDialog } from '../matrix/GapDialogs'
import { useDocumentTitle } from '../ui/title'
import { listBizId, ownView, scopedView, scopeKeys, shareLink } from '../grid/listLink'
import { scopeConditions, ScopeButtons, useListScope, type ScopeNames } from '../grid/ListScope'
import { useListView } from '../grid/useListView'
import { ViewPicker } from '../grid/ViewPicker'
import {
  createRowsMemo, moveColumn, requiredFirst, resizeColumn, setFilter, splitRows, toggleRowLines, toggleSort, type Filter, type ViewState,
} from '../grid/viewModel'
import { loadMeta, type Meta } from '../meta'
import { CommentsPanel } from '../panels/CommentsPanel'
import { DetailPanel } from '../panels/DetailPanel'
import { DrawerEdge } from '../panels/DrawerEdge'
import { canAddBiz, listRights } from '../permissions'
import { platform } from '../platform'
import { ListStore, type CellKey, type ListSnapshot } from '../sync/ListStore'
import { usePresence } from '../sync/presence'
import { useGapRows } from '../status/useGapRows'
import { useNotify, useSync, useSyncStatus } from '../sync/SyncContext'
import { ErrorNote, Loading } from '../ui/State'
import { useNames, useRefs } from '../useLookups'
import { exportDocuments, exportList, listConditions } from './exportList'
import { BulkScreens } from '../screen/BulkScreens'
import type { UnderRow } from '../ab/api'
import { GoalViews } from '../ab/GoalViews'
import { useVariant } from '../ab/useVariant'
import { OWNER_TYPES, useOwned } from '../ab/useOwned'
import type { SubRow } from '../grid/layout'
import { searchList, searchWords } from '../grid/listSearch'
import { FileMenu } from './FileMenu'
import { FilterMenu } from './FilterMenu'
import { canImport } from './import/model'
import { NewDocumentItem } from './NewDocumentItem'
import { useListSpot, useOpenDetail, type DetailTarget } from './openDetail'
import { TrashView } from './TrashView'
import { NotFound } from '../ui/NotFound'

const EMPTY: ListSnapshot = {
  items: [], byId: new Map(), links: [], pending: new Map(), rejected: new Map(), templateVersion: 0, loaded: false,
  live: false, error: null, notice: null, commentCounts: new Map(), attachmentCounts: new Map(), impactCounts: new Map(), analysis: new Map(),
}
const noSubscribe = () => () => {}
const emptySnapshot = () => EMPTY
const NOTICE_MS = 6000
const NO_IDS: number[] = []
const NO_SUBS: SubRow[] = []
const underText = (u: UnderRow) => [u.alias ?? '', u.code, u.name ?? '', u.status ?? '', u.assignee ?? ''].join('\n')
const subsKey = (type: string) => `req.list.subs.${type}`
/** Whether a 화면 or 업무 규칙 list shows the 명세 and 요청 under each row: on until the user turns it off there. */
function subsShown(type: string): boolean {
  try {
    return localStorage.getItem(subsKey(type)) !== '0'
  } catch {
    return true
  }
}
const IMPACT = 'count:impact'
/** 영향확인 필요: a plain filter on 영향, so saved views, sort and export treat it as any other. */
const IMPACT_NEEDED: Filter = { key: IMPACT, op: 'gt', value: 0 }
/** AI 검토 전: likewise a plain filter, on the 현행 분석's mark. */
const AI_UNREVIEWED: Filter = { key: AI_COUNT, op: 'gt', value: 0 }

/** The rows with this client's edits pending. */
function pendingRows(pending: ReadonlyMap<CellKey, unknown>): number[] {
  const ids = new Set<number>()
  for (const k of pending.keys()) ids.add(Number(k.slice(0, k.indexOf('|'))))
  return [...ids]
}

/** Who may add columns to the selected 업무: ADMIN, and a BA of that 업무. */
function addColumnFor(user: SessionUser | null | undefined, bizId: number | null): AddColumn {
  if (!user || (user.role !== 'ADMIN' && user.role !== 'BA')) return null
  if (bizId === null) return { allowed: false, reason: '업무를 고르면 열을 추가할 수 있습니다.' }
  if (user.role === 'BA' && !user.bizIds.includes(bizId)) return { allowed: false, reason: '이 업무의 BA만 열을 추가할 수 있습니다.' }
  return { allowed: true }
}


/**
 * /lists/:type — one item type's live list in the grid, under the view (columns, sort, filters, groups) chosen. One page
 * per list: another list in the sidebar leaves this one, as an item's page does, so it keeps its spot (useListSpot).
 */
export function ListPage() {
  const { type = '' } = useParams()
  const b = useVariant() === 'B'
  if (b && type === 'GOAL') return <GoalViews key={type} grid={(views) => <TypeList type={type} views={views} />} />
  return <TypeList key={type} type={type} />
}

/** `views`: what goes beside the title, as the RFP 요구사항 list's switch between its views. */
function TypeList({ type, views }: { type: string; views?: ReactNode }) {
  const { user } = useAuth()
  const { project, bizId: barBizId, bizIn: barBizIn, bizList, newBiz, pick } = useBiz()
  // 내 것만, a link's status and a 현황 count's 업무, 현행 시스템 and 누락 kind live in the address (grid/listLink.ts): the
  // list shows them over its view and never saves them into it. A 업무 picked in the tree on the left takes over from the
  // address's.
  const [scope, setScope] = useListScope()
  const bizId = listBizId(scope.biz, barBizId)
  // The rows of the 업무 the tree chose, each with those under it (the user's own when they have several).
  const bizIn = scope.biz === null ? barBizIn : null
  // Where a row made here goes: the 업무 chosen, else the user's only own one; none asks for it in the row's cell.
  const newRowBiz = scope.biz === null ? newBiz : bizId
  // The tree reads its stored 업무 once the 업무 list arrives: that first value is not a pick.
  const barSeen = useRef<BizPick | undefined>(undefined)
  useEffect(() => {
    if (bizList.length === 0) return
    const before = barSeen.current
    barSeen.current = pick
    if (before !== undefined && before !== pick && scope.biz) setScope({ biz: null })
  }, [pick, bizList.length, scope.biz, setScope])
  const socket = useSync()
  const status = useSyncStatus(socket)
  const [meta, setMeta] = useState<Meta | null>(null)
  const [metaFailed, setMetaFailed] = useState(false)
  useEffect(() => {
    loadMeta().then(setMeta, () => setMetaFailed(true))
  }, [])
  const typeMeta = meta?.itemTypes.find((t) => t.code === type)
  useDocumentTitle(typeMeta?.label)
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

  // 현행 시스템 shows when the project has two or more, or when a 현황 link narrows the list to one.
  const { users, systems, systemsShown } = useNames(projectId)
  const withSystem = systemsShown === null ? null : systemsShown || scope.system !== null
  const columns = useMemo(
    () => (meta && template && template.type === type && withSystem !== null ? withUsedColumn(type, buildColumns(meta, template, type, bizId, { system: withSystem })) : null),
    [meta, template, type, bizId, withSystem],
  )
  const refIdList = useMemo(
    () => (columns ? [...refIds(snap.items, columns), ...(scope.parent !== null ? [scope.parent] : [])] : NO_IDS),
    [snap.items, columns, scope.parent],
  )
  const refs = useRefs(projectId, refIdList, snap.byId)

  // The detail drawer: Mod+Enter on a row, a chip (연결 보기 at the chip's item), 열기 on a trace node, a comment. Every
  // way in goes through openDetail, which opens an item with a document on its own page instead, but for a comment.
  const [drawer, setDrawer] = useState<DetailTarget | null>(null)
  const grid = useRef<GridHandle>(null)
  const keepSpot = useListSpot(grid, !!snap.loaded)
  const openDetail = useOpenDetail({
    projectId, listType: type, listDocument: template?.type === type ? template.document === true : null,
    drawer: setDrawer, leaving: keepSpot,
  })
  const onChip = useCallback((rowId: number, ref: ItemLabel) => {
    openDetail({ type, itemId: rowId, tab: 'links', traceRoot: ref.id, traceKey: Date.now() })
  }, [type, openDetail])
  const onOpenDetail = useCallback((itemId: number, inWindow: boolean) => {
    if (inWindow) platform.openWindow(`/items/${itemId}`)
    else openDetail({ type, itemId, tab: null, traceKey: 0 })
  }, [type, openDetail])
  // A new item whose content is its document opens on 문서 once the server has given it its id.
  const createDocument = useCallback((name: string) => {
    if (!store) return
    const op = store.applyBatch({ creates: [{ type, afterId: null, values: newRowBiz === null ? { name } : { name, biz: newRowBiz } }] })
    const temp = op === null ? undefined : store.tempIdsOf(op)[0]
    if (temp === undefined) return
    const off = store.onTempMapped((t, real) => {
      if (t !== temp) return
      off()
      if (real !== null) openDetail({ type, itemId: real, tab: null, traceKey: 0 })
    })
  }, [store, type, newRowBiz, openDetail])
  const onComment = useCallback((itemId: number, field: string | null) => {
    openDetail({ type, itemId, tab: 'comments', traceKey: 0, comment: { field, key: Date.now() } })
  }, [type, openDetail])
  // The list's 댓글 panel; a thread picked there selects its cell and opens the item on 댓글.
  const [comments, setComments] = useState(false)

  const gapRows = useGapRows(projectId, scope.gap, typeMeta?.code)
  // The list's own search box: rows whose code, name or a shown cell holds every word (and, on a 화면 or 업무 규칙 list,
  // rows with a 명세 or 요청 under them that does).
  const [query, setQuery] = useState('')
  const q = useDeferredValue(query)
  const words = useMemo(() => searchWords(q), [q])
  // A 화면 or 업무 규칙 list shows the 명세 and 요청 written under each row.
  const ownerList = OWNER_TYPES.has(type)
  const [subsOn, setSubsOn] = useState(() => subsShown(type))
  const owned = useOwned(projectId, ownerList && subsOn ? type : null)
  const needOf = gapRows?.required?.of
  // The cells' lookups and link index; comment, attachment and 영향확인 counts join them apart (withComments, withAttachments,
  // withImpact), so a counts change neither rebuilds the index nor plans the view again (createRowsMemo, unless the view
  // sorts, filters or groups on that count), and the grid redraws only the rows whose counts changed.
  const looked = useMemo(
    () => meta && typeMeta
      ? makeCellContext({ kind: typeMeta.kind, meta, links: snap.links, bizList, users, systems, refs, onChip })
      : null,
    [meta, typeMeta, snap.links, bizList, users, systems, refs, onChip],
  )
  // 기준선 비교: the list against a baseline, its rows marked and the rows deleted since shown beside them (read only).
  const compare = useListCompare(projectId, typeMeta?.code, null, snap.loaded ? snap.items : null)
  // 쓰는 것 변경 of a 프로그램 list: since the 기준선 compared with, else the newest 설계 확정.
  const used = useUsedChanges(projectId, typeMeta?.code === USED_BY_TYPE, compare.on ? compare.against : undefined)
  // A 문서화 미완료 list marks each row's empty required cells: on the cells every view of the list starts from.
  const cells = useMemo(() => (looked ? withUsedChanges(withNeed(looked, needOf), used) : null), [looked, needOf, used])
  const ctx = useMemo(
    () => (cells
      ? withAnalysis(withImpact(withAttachments(withComments(cells, snap.commentCounts), snap.attachmentCounts), snap.impactCounts), snap.analysis)
      : null),
    [cells, snap.commentCounts, snap.attachmentCounts, snap.impactCounts, snap.analysis],
  )
  // Rows created here: after the active row, under the selected 업무 (a child list's rows take their parent's), and under
  // the parent the address names.
  const list = useMemo<GridList | null>(
    () => typeMeta ? { type: typeMeta.code, parent: typeMeta.kind === 'CHILD' ? scope.parent : null, child: typeMeta.kind === 'CHILD', bizId: newRowBiz } : null,
    [typeMeta, newRowBiz, scope.parent],
  )
  // What the user may change and add here: the grid shows the rest read-only (the server checks again).
  const rights = useMemo(() => (user && typeMeta ? listRights(user, typeMeta.code, typeMeta.signOff) : undefined), [user, typeMeta])
  const canAddRow = !!rights && !!list && rights.create(list.child ? null : list.bizId)
  const notify = useNotify()
  const [exporting, setExporting] = useState<string | null>(null)
  const [exportingDocs, setExportingDocs] = useState<string | null>(null)

  // The view: columns as the user arranged them, and the rows it filters, sorts and groups (kept while only other
  // cells change, so a live edit elsewhere does not reorder the list). The active row, rows created here and rows
  // edited here stay where they were, whatever the filters and sort now say, until the view or the 업무 changes
  // (pins.ts): the cursor never ends up on another row by itself.
  const lv = useListView(type)
  const { view: ownedView, setView } = lv
  const view = useMemo(() => scopedView(ownedView, scope), [ownedView, scope])
  const mine = scope.mine && user ? user.id : null
  const mineLabel = `내 ${typeMeta?.label ?? '것'}`
  const childLabel = meta?.itemTypes.find((t) => t.parent === typeMeta?.code)?.label ?? null
  // A 문서화 미완료 list puts the cells to fill right after the frozen columns, and marks the empty ones.
  const need = gapRows?.required ?? null
  const shownView = useMemo(() => (need && columns ? requiredFirst(columns, view, need.keys) : view), [need, columns, view])
  const cmp = useCompared(compare, { columns, view: shownView, items: snap.items, cells, rights, childLabel })
  const shown = cmp.shown
  const impactOnly = view.filters.some((f) => f.key === IMPACT && f.op === 'gt' && f.value === 0)
  const aiOnly = view.filters.some((f) => f.key === AI_COUNT && f.op === 'gt' && f.value === 0)
  const analysed = !!columns?.some((c) => c.key === AI_COUNT)
  const reviewer = user?.role === 'ADMIN' || user?.role === 'BA'
  // A 현업 has no 기준선 비교, and writes a 요청 in 요구사항 쓰기, which shows the 비슷한 요청 first.
  const business = user?.role === 'BUSINESS'
  // A BA or 개발자 with no 업무 adds nothing here; say why rather than leave the 행 추가 button out silently.
  const noBiz = !!user && (user.role === 'BA' || user.role === 'DEV') && user.bizIds.length === 0 && type !== 'GOAL'
  const unreviewed = useMemo(() => [...snap.analysis.values()].some((m) => m.unreviewed), [snap.analysis])
  const deletions = useMemo(() => [...snap.analysis.values()].some((m) => m.proposals[DELETE] !== undefined), [snap.analysis])
  // 바뀐 행만 is a filter too: turning it on or off lets the pins go, as any other filter does.
  const { pins, pin, hold } = usePins(store, [view.sort, cmp.listView.filters, view.groupBy, bizId, bizIn, mine, type, gapRows, q])
  const found = useMemo(
    () => (words.length && snap.loaded && cmp.listColumns && cells
      ? searchList(words, snap.items, cmp.listColumns, cells, owned.byOwner, underText) : null),
    [words, snap.loaded, snap.items, cmp.listColumns, cells, owned.byOwner],
  )
  const only = useMemo(() => {
    const gap = gapRows?.ids ?? null
    if (!found) return gap
    return gap ? new Set([...found.ids].filter((id) => gap.has(id))) : found.ids
  }, [gapRows, found])
  const rowsMemo = useState(createRowsMemo)[0]
  const rowCells = useMemo(() => (ctx ? withChanges(ctx, cmp.index) : null), [ctx, cmp.index])
  const rctx = useMemo(
    () => (rowCells && gapRows !== undefined
      ? { cells: rowCells, bizId, bizIn, mine, pinned: pins, only, parent: scope.parent } : null),
    [rowCells, bizId, bizIn, mine, pins, gapRows, only, scope.parent],
  )
  // A 업무 typed in a row's 업무 cell that the project lacks: added under the row's 업무 (the top with none), then set.
  const addBiz = useAddBiz()
  const addChoice = useCallback((col: ColumnDef, item: ItemDto, text: string): ChoiceAdd | null => {
    // A 선택's value the column lacks: added to its choices by one who may edit the column, then set.
    if (col.fieldType === 'SELECT' || col.fieldType === 'MULTI_SELECT') {
      if (projectId === undefined || !typeMeta || !canEditColumn(user, col)) return null
      return {
        label: `'${text}' 추가`,
        run: () => columnApi.update(projectId, typeMeta.code, col, { choices: [...(col.choices ?? []), text] }).then(
          () => {
            setTemplateTick((n) => n + 1)
            return { choice: text, value: text, local: text }
          },
          (e: unknown) => {
            notify(e instanceof ApiError ? e.message : '선택지를 추가하지 못했습니다. 잠시 뒤 다시 해 보세요.')
            return null
          },
        ),
      }
    }
    if (col.key !== 'biz' || !addBiz) return null
    if (bizList.some((b) => b.name.trim().toLowerCase() === text.toLowerCase())) return null
    const parent = typeof item.bizId === 'number' ? item.bizId : null
    if (!canAddBiz(user, parent)) return null
    const under = parent === null ? '' : ` · ${bizList.find((b) => b.id === parent)?.name ?? ''} 아래`
    return {
      label: `'${text}' 업무 추가${under}`,
      run: () => addBiz(text, parent).then(
        (made) => ({ choice: made.name, value: made.code, local: made.id }),
        (e: unknown) => {
          notify(e instanceof ApiError ? e.message : '업무를 추가하지 못했습니다. 잠시 뒤 다시 해 보세요.')
          return null
        },
      ),
    }
  }, [addBiz, bizList, user, notify, projectId, typeMeta])
  const viewRows = cmp.listColumns && cmp.rows && rctx ? rowsMemo(cmp.rows, cmp.listView, cmp.listColumns, rctx) : null
  const split = useMemo(() => (viewRows ? splitRows(viewRows) : null), [viewRows])
  // The 명세 and 요청 under each row shown: a row kept by some of them alone shows just those.
  const subRows = useMemo(() => {
    const by = owned.byOwner
    if (!split || !ownerList || !subsOn || !by) return NO_SUBS
    const out: SubRow[] = []
    split.items.forEach((it, r) => {
      for (const u of found?.under.get(it.id) ?? by.get(it.id) ?? []) {
        out.push({
          key: `${it.id}:${u.id}`, at: r + 1, id: u.id, type: u.type, tag: u.type === 'BA_REQ' ? '명세' : '요청',
          code: u.alias ?? u.code, name: u.name, status: u.status, who: u.assignee,
        })
      }
    })
    return out
  }, [split, ownerList, subsOn, owned.byOwner, found])
  const onOpenSub = useCallback((itemId: number, t: string) => openDetail({ type: t, itemId, tab: null, traceKey: 0 }), [openDetail])
  // As wide as the grid draws its row number: the drawer leaves the grid room for it (app.css, DrawerEdge).
  const rowNum = useMemo(
    () => rowNumWidth(split?.items ?? [], snap.commentCounts, snap.impactCounts, snap.analysis),
    [split, snap.commentCounts, snap.impactCounts, snap.analysis],
  )
  const active = useRef<number | null>(null)
  const editing = useMemo(() => pendingRows(snap.pending), [snap.pending])
  if (split) {
    hold(split.items, { active: active.current, editing, live: (id) => snap.byId.has(id), reorders: view.sort.length > 0 || view.groupBy != null })
  }

  // Presence: who else views this list (header avatars) and the cell each is on (outlines in the grid).
  const listKey = useMemo(() => (projectId !== undefined && typeMeta ? { project: projectId, type: typeMeta.code, parent: null } : null), [projectId, typeMeta])
  const presence = usePresence(socket, listKey, snap.live)
  const others = useMemo(() => presence.users.filter((u) => u.id !== user?.id), [presence.users, user?.id])
  const marks = useMemo<PresenceMark[]>(
    () => others.flatMap((u) => (u.item !== null && u.field ? [{ userId: u.id, name: u.name, color: u.color, id: u.item, key: u.field }] : [])),
    [others],
  )
  const presenceFocus = presence.focus
  // The active cell for the proposal bar, apart from the page's state: moving the cursor redraws the bar alone.
  const cursor = useState(cursorBox)[0]
  const onCursor = useCallback((cell: GridCursor | null, focused: boolean) => {
    active.current = cell?.id ?? null
    cursor.set(cell)
    presenceFocus(focused ? cell : null)
  }, [presenceFocus, cursor])

  // 검토 완료 of the selected rows a 현행 분석 wrote: those of 업무 the user is a BA of (ADMIN: all).
  const [reviewing, setReviewing] = useState(false)
  const reviewSelected = () => {
    const ids = user ? reviewableIds(grid.current?.selectedIds() ?? [], snap.analysis, snap.byId, user) : []
    if (!ids.length || projectId === undefined) {
      notify('검토할 행을 고르세요. 내 업무의 AI 검토 전 행만 검토합니다.')
      return
    }
    setReviewing(true)
    analysisApi.review(projectId, ids).then(
      (r) => notify(`${r.reviewed.toLocaleString('ko-KR')}건을 검토 완료로 바꿨습니다.`),
      (e: unknown) => notify(e instanceof ApiError ? e.message : '검토하지 못했습니다. 잠시 뒤 다시 해 보세요.'),
    ).finally(() => {
      setReviewing(false)
      grid.current?.focus()
    })
  }

  // 삭제 제안 받아들이기 of the selected rows: what goes (and the links with it) is asked first; 휴지통 gives it back.
  const [deleting, setDeleting] = useState<{ ids: number[]; items: number; links: number } | null>(null)
  const deleteSelected = () => {
    const ids = user ? deletableIds(grid.current?.selectedIds() ?? [], snap.analysis, snap.byId, user) : []
    if (!ids.length || projectId === undefined) {
      notify('삭제 제안이 있는 행을 고르세요. 내 업무의 행만 받아들입니다.')
      return
    }
    analysisApi.deletionsPreview(projectId, ids).then(
      (r) => setDeleting({ ids, ...r }),
      (e: unknown) => notify(e instanceof ApiError ? e.message : '삭제 제안을 읽지 못했습니다. 잠시 뒤 다시 해 보세요.'),
    )
  }

  // 요구사항에 잇기: the selected 산출물 rows, linked to one BA 요구사항 or IT 요건 at once (the 추적표's 누락 action).
  const [linking, setLinking] = useState<number[] | null>(null)
  const linkSelected = () => {
    const ids = grid.current?.selectedIds() ?? []
    if (!ids.length) {
      notify('요구사항에 이을 행을 고르세요. 행 번호를 끌면 여러 행을 고릅니다.')
      return
    }
    setLinking(ids)
  }
  // What to do with picked rows, on a bar over the grid's foot while rows are picked.
  const [picked, setPicked] = useState(0)
  const pickActions = [
    analysed && reviewer && unreviewed && (
      <button key="review" type="button" className="btn sm" disabled={reviewing} title="고른 행을 검토 완료로 바꿉니다." onClick={reviewSelected}>검토 완료</button>
    ),
    analysed && reviewer && deletions && (
      <button key="delete" type="button" className="btn sm" title="고른 행 가운데 새 현행 분석에 없는 행을 휴지통으로 옮깁니다."
        onClick={deleteSelected}>삭제 제안 받아들이기</button>
    ),
    reviewer && typeMeta?.kind !== 'REQUIREMENT' && (
      <button key="link" type="button" className="btn sm" title="고른 행을 BA 요구사항이나 IT 요건 하나에 한 번에 연결합니다." onClick={linkSelected}>요구사항에 잇기</button>
    ),
  ].filter(Boolean)

  const linkTo = async (req: ItemRef, ids: number[]): Promise<string | null> => {
    try {
      const r = await api.post<{ linked: number }>(`/api/projects/${projectId}/gaps/link`, { reqId: req.id, itemIds: ids })
      notify(r.linked > 0 ? `${r.linked.toLocaleString('ko-KR')}건을 ${req.code}에 연결했습니다.` : `고른 행은 이미 ${req.code}에 연결되어 있습니다.`)
      setLinking(null)
      grid.current?.focus()
      return null
    } catch (e) {
      return e instanceof ApiError ? e.message : '연결하지 못했습니다. 잠시 뒤 다시 해 보세요.'
    }
  }

  // 휴지통: the type's deleted items instead of the grid; ?deleted=1 opens on it (an item page's 휴지통 보기).
  const opened = useLocation()
  const [trash, setTrash] = useState(() => new URLSearchParams(opened.search).get('deleted') === '1')
  const [bulkScreens, setBulkScreens] = useState(false)

  // The drawer's store: this list's own for an item of its type, else one for the item alone (never a second store
  // on this list).
  const otherType = drawer && drawer.type !== type ? drawer.type : null
  const otherId = otherType ? drawer!.itemId : null
  const [single, setSingle] = useState<{ store: ListStore; type: string; id: number } | null>(null)
  useEffect(() => {
    if (!otherType || otherId === null || projectId === undefined || !socket) return
    const s = new ListStore({ project: projectId, type: otherType, itemId: otherId, socket, api })
    setSingle({ store: s, type: otherType, id: otherId })
    void s.load()
    return () => {
      s.dispose()
      setSingle(null)
    }
  }, [otherType, otherId, projectId, socket])
  const drawerStore = !drawer ? null : drawer.type === type ? store
    : single && single.type === drawer.type && single.id === drawer.itemId ? single.store : null
  const [menu, setMenu] = useState<{ key: string; anchor: DOMRect } | null>(null)
  // F37: a column's filter checklist counts within the list as it is (its 업무 and the other conditions), not the project.
  const menuKey = menu?.key ?? null
  const menuItems = useMemo(
    () => (menuKey && cmp.listColumns && cmp.rows && rctx ? rowsBesides(cmp.rows, cmp.listView, cmp.listColumns, rctx, menuKey) : snap.items),
    [menuKey, cmp.listColumns, cmp.rows, cmp.listView, rctx, snap.items],
  )
  // 열 추가 and 열 편집 as a dialog: for the 업무 chosen, or the 업무 that added the column.
  const [dialog, setDialog] = useState<{ fieldKey: string | null; bizId: number } | null>(null)
  // The header's +: a new column for the 업무 chosen, or the whole project.
  const [newCol, setNewCol] = useState<DOMRect | null>(null)
  const newColScope = addColumnScope(user, bizId)
  const mayAddCol = newColScope !== null
  const header = useMemo<HeaderControls | undefined>(() => columns ? {
    sort: view.sort,
    filters: view.filters,
    groupBy: view.groupBy,
    onResize: (key, width) => setView((v) => resizeColumn(v, columns, key, width)),
    onReorder: (key, before) => setView((v) => moveColumn(v, columns, key, before)),
    onSort: (key, additive) => setView((v) => toggleSort(v, key, additive)),
    onMenu: (key, anchor) => setMenu({ key, anchor }),
    editable: (key) => {
      const col = columns.find((c) => c.key === key)
      return !!col && canEditColumn(user, col)
    },
    onAddColumn: mayAddCol && !trash ? setNewCol : undefined,
  } : undefined, [columns, view.sort, view.filters, view.groupBy, setView, user, mayAddCol, trash])
  const closeMenu = () => {
    setMenu(null)
    grid.current?.focus()
  }
  const biz = bizList.find((b) => b.id === bizId) ?? null
  const dialogBiz = dialog ? bizList.find((b) => b.id === dialog.bizId) ?? null : null
  /** A column's name, choices and type, edited at the top of its menu; the template is read again after each. */
  const columnEdit = (projectId: number, type: string, col: ColumnDef): ColumnEdit => {
    const save = (f: () => Promise<unknown>) => f().then(() => {
      setTemplateTick((n) => n + 1)
      return null
    }, (e: unknown) => (e instanceof ApiError ? e.message : '열을 저장하지 못했습니다. 잠시 뒤 다시 해 보세요.'))
    return {
      rename: (label) => save(() => columnApi.update(projectId, type, col, { label })),
      setChoices: (choices) => save(() => columnApi.update(projectId, type, col, { choices })),
      setType: (to) => save(() => columnApi.changeType(projectId, type, col, to)),
    }
  }
  const scopeNames: ScopeNames = {
    biz: (id) => (id === null ? '업무 없음' : bizList.find((b) => b.id === id)?.name ?? String(id)),
    system: (id) => systems.get(id) ?? String(id),
    gap: gapRows?.label ?? null,
    parent: (id) => refs.get(id)?.code ?? `#${id}`,
    mine: mineLabel,
  }
  const here = useLocation()

  const [noticeShown, setNoticeShown] = useState<number | null>(null)
  useEffect(() => {
    if (!snap.notice) return
    setNoticeShown(snap.notice.at)
    const t = setTimeout(() => setNoticeShown(null), NOTICE_MS)
    return () => clearTimeout(t)
  }, [snap.notice])

  if (metaFailed) return <ErrorNote>기본 정보를 불러오지 못했습니다. 새로 고쳐 보세요.</ErrorNote>
  if (!meta) return null
  if (!typeMeta) return <NotFound />

  return (
    <div className="listwrap">
    {!scope.parent && <BizTreeFilter />}
    <section className="listpage" aria-label={typeMeta.label} data-live={snap.live}>
      <header className="listhead">
        <h2>{typeMeta.label}</h2>
        {views}
        {snap.loaded && (
          <span className="meta" aria-label="건수">
            {countLabel(split?.items.length ?? (cmp.rows ?? snap.items).length, (cmp.rows ?? snap.items).length, [
              scope.biz === null ? (pick === null ? '' : bizPart(pickName(bizList, pick)))
                : bizId !== null ? bizPart(bizList.find((b) => b.id === bizId)?.name ?? String(bizId)) : '',
              mine !== null ? mineLabel : '',
              gapRows?.label ?? '',
              scope.parent !== null ? '상위 항목' : '',
              cmp.listView.filters.length > 0 ? '필터' : '',
              words.length > 0 ? '찾기' : '',
            ].filter(Boolean))}
          </span>
        )}
        {projectId !== undefined && user && (
          <ViewPicker key={typeMeta.code} projectId={projectId} type={typeMeta.code} user={user} biz={biz} bizList={bizList} viewId={lv.viewId}
            view={ownedView} onPick={lv.pick} notify={notify} />
        )}
        {snap.loaded && !trash && (
          <input type="search" className="inp listfind" placeholder={`${typeMeta.label}에서 찾기`} aria-label={`${typeMeta.label}에서 찾기`}
            title={ownerList && subsOn ? 'ID, 이름, 보이는 칸에서 찾습니다. 아래에 펼친 명세와 요청도 찾습니다.' : 'ID, 이름, 보이는 칸에서 찾습니다. 낱말을 띄어 쓰면 모두 들어 있는 행만 남습니다.'}
            value={query} onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && query) {
                e.preventDefault()
                setQuery('')
              }
            }} />
        )}
        <div className="grow" />
        {others.length > 0 && (
          <ul className="avatars" aria-label="보는 사람">
            {others.map((u) => <li key={u.id} title={u.name} style={{ background: u.color }}>{u.name.slice(0, 1)}</li>)}
          </ul>
        )}
        <div className="tgroup" role="group" aria-label="보기 조건">
          <ScopeButtons scope={scope} onScope={setScope} names={scopeNames} />
          <FilterMenu toggles={[
            ...(!trash ? [{
              label: mineLabel, hint: '내가 담당자이거나 만든 행', title: '내가 담당자이거나 만든 행만 봅니다.', on: scope.mine,
              toggle: () => setScope({ mine: !scope.mine }),
            }] : []),
            ...(!trash ? [{
              label: '영향확인 필요', hint: '다시 볼 행', title: '다른 항목이 바뀌어 다시 볼 행만 봅니다.', on: impactOnly,
              toggle: () => setView((v) => setFilter(v, IMPACT, impactOnly ? null : IMPACT_NEEDED)),
            }] : []),
            ...(analysed && !trash && (snap.analysis.size > 0 || aiOnly) ? [{
              label: 'AI 검토 전', hint: '현행 분석이 쓴 행', title: '현행 분석이 쓰고 아직 검토하지 않은 행만 봅니다.', on: aiOnly,
              toggle: () => setView((v) => setFilter(v, AI_COUNT, aiOnly ? null : AI_UNREVIEWED)),
            }] : []),
            {
              label: '삭제된 항목', hint: '휴지통', title: '휴지통에 있는 이 목록의 항목을 봅니다. 여기서 복원합니다.', on: trash,
              toggle: () => {
                if (!trash) presenceFocus(null) // the grid goes away without a blur
                setTrash(!trash)
              },
            },
            ...(!business && snap.loaded && !trash ? [{
              label: '기준선 비교', hint: '추가, 삭제, 변경 표시', title: '기준선과 비교해 추가, 삭제, 변경된 행을 표시합니다.', on: compare.on,
              toggle: compare.on ? compare.stop : compare.start, sep: true,
            }] : []),
          ]} />
        </div>
        {snap.loaded && store && !trash && canAddRow && typeMeta.body === 'DOCUMENT' && <NewDocumentItem label={typeMeta.label} onCreate={createDocument} />}
        {snap.loaded && store && !trash && canAddRow && !(business && type === 'BIZ_REQ') && (
          <button type="button" className="btn" onClick={() => grid.current?.insertRow()}><Plus />행 추가</button>
        )}
        {snap.loaded && !trash && !canAddRow && noBiz && (
          <span className="meta" role="note">
            담당 업무가 없어 추가할 수 없습니다.{' '}
            {user?.role === 'BA'
              ? <><Link to="/admin/project">프로젝트 관리</Link>에서 업무를 만들면 바로 씁니다.</>
              : '관리자에게 업무 배정을 요청하세요.'}
          </span>
        )}
        {(exporting ?? exportingDocs) !== null && <span className="meta" role="status">{exporting ?? exportingDocs}</span>}
        <div className="tgroup seg" role="group" aria-label="보기 전환">
          <button type="button" className="btn" aria-pressed={comments} title="열린 댓글을 목록 옆에 봅니다." onClick={() => setComments(!comments)}>댓글</button>
          {ownerList && !trash && (
            <button type="button" className="btn" aria-pressed={subsOn}
              title={`${type === 'SCREEN' ? '화면' : '규칙'}마다 그 아래에 쓴 명세와 요청을 펼쳐 봅니다. 다시 누르면 접습니다.`}
              onClick={() => {
                const on = !subsOn
                setSubsOn(on)
                try {
                  localStorage.setItem(subsKey(type), on ? '1' : '0')
                } catch {
                  // the choice lasts this visit only
                }
              }}>명세·요청</button>
          )}
          <button type="button" className="btn" aria-pressed={view.rowLines === 'fit'} title="행 높이를 칸의 내용에 맞춰 늘립니다. 긴 칸은 열 줄까지 봅니다. 다시 누르면 한 줄로 봅니다."
            onClick={() => setView(toggleRowLines)}>행 높이 맞춤</button>
        </div>
        <FileMenu groups={[
          {
            label: '공유',
            actions: [{
              label: '링크 복사', hint: '같은 조건으로 열림', title: '이 목록의 주소를 복사합니다. 받은 사람도 같은 조건으로 봅니다.',
              run: () => void platform.writeClipboardText(absoluteUrl(shareLink(here.pathname, here.search, bizId)))
                .then(() => notify('링크를 복사했습니다.'), () => notify('링크를 복사하지 못했습니다.')),
            }],
          },
          {
            label: '내보내기',
            actions: [
              ...(snap.loaded && split && shown && projectId !== undefined && !trash ? [{
                label: '엑셀 내보내기', hint: '보이는 행과 열', title: '지금 보이는 행과 열을 엑셀 파일로 내려받습니다.', disabled: exporting !== null || exportingDocs !== null,
                run: () => void exportList({
                  projectId, type: typeMeta.code, typeLabel: typeMeta.label, rows: split.items, columns: shown.columns,
                  compare: cmp.index && compare.against !== undefined ? { against: compare.against } : undefined,
                  conditions: listConditions({
                    bar: scope.biz === null && pick !== null ? pickName(bizList, pick) : null, scope: scopeConditions(scope, scopeNames), scopeKeys: scopeKeys(scope),
                    filters: view.filters, columns: columns ?? [], items: snap.items, cells: ctx,
                  }),
                  whenSaved: () => socket?.whenSaved() ?? Promise.resolve(), unsaved: () => socket?.getStatus().unsaved ?? 0,
                  postFile: api.postFile, saveFile: platform.saveFile, notify, progress: setExporting,
                }),
              }] : []),
              ...(snap.loaded && split && template?.type === type && template.document && projectId !== undefined && !trash ? [{
                label: '문서 내보내기', hint: '.md + 그림 zip', title: '지금 보이는 행의 문서를 .md 파일과 그림을 묶은 zip으로 내려받습니다.',
                disabled: exporting !== null || exportingDocs !== null,
                run: () => void exportDocuments({
                  projectId, type: typeMeta.code, typeLabel: typeMeta.label, rows: split.items,
                  postFile: api.postFile, saveFile: platform.saveFile, notify, progress: setExportingDocs,
                }),
              }] : []),
              ...(snap.loaded && !trash ? [{
                label: '문서로 보기', hint: '인쇄', title: '지금 보기의 행을 한 건씩 문서로 읽고 표지를 붙여 인쇄합니다.', to: documentPath(typeMeta.code, here.search),
              }] : []),
            ],
          },
          {
            label: '가져오기',
            actions: [
              ...(!trash && !(business && type === 'BIZ_REQ') && canImport(user, typeMeta) ? [{
                label: '엑셀 가져오기', title: '엑셀 파일의 행으로 이 목록에 행을 추가하거나 고칩니다.', to: `/import?type=${encodeURIComponent(typeMeta.code)}`,
              }] : []),
              ...(!trash && typeMeta.code === 'SCREEN' && projectId !== undefined && rights && bizList.some((b) => b.active && rights.create(b.id)) ? [{
                label: 'HTML로 화면 만들기', hint: '여러 개', title: 'HTML 파일, 폴더, zip마다 화면을 하나씩 만들고 HTML을 첫 판으로 올립니다.', run: () => setBulkScreens(true),
              }] : []),
              ...(analysed && !trash && reviewer && typeMeta.kind !== 'CHILD' ? [{
                label: '현행 분석 가져오기', title: '현행 분석 파일(JSON 또는 ZIP)을 가져와 검토합니다.', to: '/analysis',
              }] : []),
            ],
          },
        ]} />
        {snap.loaded && !trash && typeMeta.code === 'BIZ_REQ' && <WriteButton />}
        {status.state !== 'open' && (
          <span className="connstate" role="status">{status.state === 'connecting' ? '연결 중…' : '연결 끊김. 다시 연결하는 중…'}</span>
        )}
      </header>
      {snap.loaded && !trash && <CompareBar compare={compare} at={null} />}
      {bulkScreens && projectId !== undefined && rights && (
        <BulkScreens projectId={projectId} choices={bizList.filter((b) => b.active && rights.create(b.id))} initialBiz={newRowBiz ?? null}
          onClose={() => setBulkScreens(false)} />
      )}
      {snap.error && <ErrorNote>{snap.error}</ErrorNote>}
      {snap.notice && noticeShown === snap.notice.at && <ErrorNote polite>{snap.notice.message}</ErrorNote>}
      <div className="listbody" style={{ '--rownum-w': `${rowNum}px` } as CSSProperties}>
        {!snap.loaded || !columns || !shown || !split || !cmp.ctx || !store || !list ? (
          <Loading>목록을 불러오는 중…</Loading>
        ) : trash ? (
          <TrashView store={store} label={typeMeta.label} rights={rights} />
        ) : (
          <Grid key={type} ref={grid} label={typeMeta.label} columns={shown.columns} frozen={shown.frozen} rows={split.items}
            groups={split.groups} subRows={subRows} onOpenSub={onOpenSub} pending={snap.pending} rejected={snap.rejected} ctx={cmp.ctx} commentCounts={snap.commentCounts}
            attachmentCounts={snap.attachmentCounts} impactCounts={snap.impactCounts} analysis={snap.analysis} store={store} list={list} rights={cmp.rights}
            sorted={view.sort.length > 0 || view.groupBy != null} rowLines={view.rowLines} header={header} onCreated={pin} notify={notify}
            onCursor={onCursor} onRowsPicked={setPicked} onOpenDetail={onOpenDetail} codeLinks={business} onComment={onComment} presence={marks} addChoice={addChoice} />
        )}
        {picked > 0 && !trash && snap.loaded && pickActions.length > 0 && (
          <div className="selbar" role="region" aria-label="고른 행">
            <span className="meta">고른 행</span>
            {pickActions}
          </div>
        )}
        {!trash && snap.analysis.size > 0 && columns && (
          <ProposalBar cursor={cursor} marks={snap.analysis} items={snap.byId} columns={columns} user={user ?? null} onDone={(text) => {
            notify(text)
            grid.current?.focus()
          }} />
        )}
        {linking && projectId !== undefined && (
          <LinkDialog projectId={projectId} n={linking.length} onClose={() => setLinking(null)} onLink={(req) => linkTo(req, linking)} />
        )}
        {deleting && projectId !== undefined && (
          <ConfirmDialog title={`${deleting.items.toLocaleString('ko-KR')}건을 휴지통으로 옮길까요?`} submitLabel="휴지통으로"
            note={deleting.links > 0
              ? `새 현행 분석에 없는 행입니다. 걸린 연결 ${deleting.links.toLocaleString('ko-KR')}건도 함께 보이지 않게 됩니다. 휴지통에서 되살리면 연결도 돌아옵니다.`
              : '새 현행 분석에 없는 행입니다. 휴지통에서 되살릴 수 있습니다.'}
            onClose={() => {
              setDeleting(null)
              grid.current?.focus()
            }}
            onConfirm={async () => {
              try {
                const r = await analysisApi.acceptDeletions(projectId, deleting.ids)
                notify(`${r.deleted.toLocaleString('ko-KR')}건을 휴지통으로 옮겼습니다.`)
                return null
              } catch (e) {
                return e instanceof ApiError ? e.message : '휴지통으로 옮기지 못했습니다. 잠시 뒤 다시 해 보세요.'
              }
            }} />
        )}
        {comments && projectId !== undefined && store && (
          <CommentsPanel projectId={projectId} type={typeMeta.code} columns={columns} items={snap.byId} watch={store.watchComments}
            onClose={() => setComments(false)} onPick={(t) => {
              grid.current?.goTo(t.item.id, t.field)
              openDetail({ type, itemId: t.item.id, tab: 'comments', traceKey: 0 })
            }} />
        )}
        {drawer && drawerStore && projectId !== undefined && user && <DrawerEdge userId={user.id} />}
        {drawer && drawerStore && projectId !== undefined && (
          <DetailPanel mode="drawer" store={drawerStore} itemId={drawer.itemId} meta={meta} projectId={projectId} tab={drawer.tab}
            onTab={(tab) => setDrawer({ ...drawer, tab, comment: undefined })} traceRoot={drawer.traceRoot} traceKey={drawer.traceKey}
            comment={drawer.comment}
            onOpen={(ref, comment) => openDetail({ type: ref.type, itemId: ref.id, tab: comment ? 'comments' : null, traceKey: 0, comment })}
            onClose={() => {
              setDrawer(null)
              owned.reload()
              grid.current?.focus()
            }} />
        )}
      </div>
      {menu && columns && shown && ctx && (
        <OpenColumnMenu menu={menu} columns={columns} shown={shown.columns} frozen={shown.frozen} view={view} items={menuItems}
          ctx={ctx} user={user} bizId={bizId} onView={(v) => {
            const own = ownView(v, ownedView, scope)
            setView(() => own.view)
            if (Object.keys(own.drop).length) setScope(own.drop)
          }} onClose={closeMenu}
          onAdd={() => bizId !== null && setDialog({ fieldKey: null, bizId })}
          onEdit={(key, owner) => setDialog({ fieldKey: key, bizId: owner })}
          edit={projectId === undefined ? undefined : (col) => columnEdit(projectId, typeMeta.code, col)} />
      )}
      {dialog && dialogBiz && projectId !== undefined && (
        <AddColumnDialog projectId={projectId} type={typeMeta.code} biz={dialogBiz}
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
      {newCol && newColScope && projectId !== undefined && (
        <NewColumn anchor={newCol} projectId={projectId} type={typeMeta.code} bizId={newColScope.bizId}
          bizName={newColScope.bizId === null ? null : bizList.find((b) => b.id === newColScope.bizId)?.name ?? null}
          onClose={() => {
            setNewCol(null)
            grid.current?.focus()
          }}
          onAdded={(label) => {
            setNewCol(null)
            setTemplateTick((n) => n + 1)
            notify(`'${label}' 열을 추가했습니다.`)
            grid.current?.focus()
          }} />
      )}
    </section>
    </div>
  )
}

/** The column menu for the header it was opened from, with what this user may do to the column. */
function OpenColumnMenu({ menu, columns, shown, frozen, view, items, ctx, user, bizId, onView, onClose, onAdd, onEdit, edit }: {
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
  /** 열 편집 of a 업무's column: its key and that 업무. */
  onEdit: (fieldKey: string, bizId: number) => void
  edit?: (col: ColumnDef) => ColumnEdit
}) {
  const col = columns.find((c) => c.key === menu.key)
  const data = shown.filter((c) => c.key !== ROW_NUM)
  if (!col) return null
  const editable = canEditColumn(user, col)
  const owner = col.bizId
  return (
    <ColumnMenu col={col} anchor={menu.anchor} view={view} base={columns} shownIndex={data.findIndex((c) => c.key === col.key)}
      frozen={frozen} items={items} cells={ctx} onView={onView} addColumn={addColumnFor(user, bizId)}
      onAddColumn={() => {
        onClose()
        onAdd()
      }}
      onEditColumn={editable && owner != null ? () => {
        onClose()
        onEdit(col.key.slice('fields.'.length), owner)
      } : undefined}
      edit={editable ? edit?.(col) : undefined}
      onClose={onClose} />
  )
}
