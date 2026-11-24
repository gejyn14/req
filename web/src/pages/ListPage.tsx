import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useParams } from 'react-router'
import { api } from '../api/http'
import type { ResolvedTemplate } from '../api/types'
import { useBiz } from '../biz/BizContext'
import { makeCellContext } from '../grid/cells'
import { buildColumns } from '../grid/columns'
import type { GridList } from '../grid/actions'
import { Grid, type GridHandle } from '../grid/Grid'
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

/** /lists/:type — one item type's live list in the grid. */
export function ListPage() {
  const { type = '' } = useParams()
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
        {snap.loaded && <span className="meta">{snap.items.length.toLocaleString('ko-KR')}건</span>}
        <div className="grow" />
        {snap.loaded && store && <button type="button" className="btn" onClick={() => grid.current?.insertRow()}>행 추가</button>}
        {status.state !== 'open' && (
          <span className="connstate" role="status">{status.state === 'connecting' ? '연결 중…' : '연결 끊김 · 다시 연결하는 중…'}</span>
        )}
      </header>
      {snap.error && <p className="error" role="alert">{snap.error}</p>}
      {snap.notice && noticeShown === snap.notice.at && <p className="error" role="status">{snap.notice.message}</p>}
      {!snap.loaded || !columns || !ctx || !store || !list ? (
        <p className="meta">목록을 불러오는 중…</p>
      ) : (
        <Grid key={type} ref={grid} label={typeMeta.label} columns={columns} rows={snap.items} pending={snap.pending}
          rejected={snap.rejected} ctx={ctx} store={store} list={list} sorted={false} notify={notify} />
      )}
    </section>
  )
}
