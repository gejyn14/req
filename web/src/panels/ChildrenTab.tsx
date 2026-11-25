import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { api } from '../api/http'
import type { ItemDto, ResolvedTemplate } from '../api/types'
import { useAuth } from '../auth/AuthContext'
import { useBiz } from '../biz/BizContext'
import type { GridList } from '../grid/actions'
import { makeCellContext } from '../grid/cells'
import { buildColumns } from '../grid/columns'
import { Grid, type GridHandle } from '../grid/Grid'
import type { ItemTypeMeta, Meta } from '../meta'
import { listRights } from '../permissions'
import { ListStore } from '../sync/ListStore'
import { useNotify, useSync } from '../sync/SyncContext'
import { useNames } from '../useLookups'

/**
 * 하위 항목: the parent's child rows (화면 IO 항목 of a 화면…) in a nested grid over their own store, the list
 * `(child type, parent)`: edits, 행 추가, paste and undo work as in any list, and the rows show in the flat list too.
 * Its comment marks come from that store; keymap.comment on a row calls `onComment` with the child.
 */
export function ChildrenTab({ parent, childType, meta, projectId, onComment }: {
  parent: ItemDto; childType: ItemTypeMeta; meta: Meta; projectId: number; onComment?: (child: ItemDto, field: string | null) => void
}) {
  const socket = useSync()
  const notify = useNotify()
  const [store, setStore] = useState<ListStore | null>(null)
  useEffect(() => {
    if (!socket) return
    const s = new ListStore({ project: projectId, type: childType.code, parent: parent.id, socket, api })
    setStore(s)
    void s.load()
    return () => {
      s.dispose()
      setStore(null)
    }
  }, [socket, projectId, childType.code, parent.id])
  const snap = useSyncExternalStore(store?.subscribe ?? noSubscribe, store?.getSnapshot ?? noSnapshot)

  // Child rows take their parent's 업무: the template as that 업무 sees it, again on a template push.
  const [template, setTemplate] = useState<ResolvedTemplate | null>(null)
  const version = snap?.templateVersion ?? 0
  useEffect(() => {
    let live = true
    api.get<ResolvedTemplate>(`/api/projects/${projectId}/templates/${childType.code}?biz=${parent.bizId ?? ''}`)
      .then((t) => live && setTemplate(t), () => {})
    return () => {
      live = false
    }
  }, [projectId, childType.code, parent.bizId, version])
  const columns = useMemo(
    () => template && template.type === childType.code
      ? buildColumns(meta, template, childType.code, parent.bizId).filter((c) => c.key !== 'parent') // it is this item
      : null,
    [meta, template, childType.code, parent.bizId],
  )
  const { bizList } = useBiz()
  const { users, systems } = useNames(projectId)
  const links = snap?.links
  const ctx = useMemo(
    () => (links ? makeCellContext({ kind: 'CHILD', meta, links, bizList, users, systems }) : null),
    [meta, links, bizList, users, systems],
  )
  const list = useMemo<GridList>(() => ({ type: childType.code, parent: parent.id, child: true, bizId: parent.bizId }), [childType.code, parent.id, parent.bizId])
  const { user } = useAuth()
  const rights = useMemo(() => (user ? listRights(user, childType.code) : undefined), [user, childType.code])
  const grid = useRef<GridHandle>(null)

  if (!store || !snap || !snap.loaded || !columns || !ctx) return <p className="meta">하위 항목을 불러오는 중…</p>
  return (
    <div className="childtab">
      <div className="tabbar">
        <span className="meta">{childType.label} {snap.items.length.toLocaleString('ko-KR')}건</span>
        <div className="grow" />
        {rights?.create(parent.bizId) && <button type="button" className="btn sm" onClick={() => grid.current?.insertRow()}>행 추가</button>}
      </div>
      {snap.error && <p className="error" role="alert">{snap.error}</p>}
      <Grid ref={grid} label={childType.label} columns={columns} frozen={2} rows={snap.items} pending={snap.pending} rejected={snap.rejected}
        ctx={ctx} commentCounts={snap.commentCounts} attachmentCounts={snap.attachmentCounts} impactCounts={snap.impactCounts} store={store}
        list={list} rights={rights} notify={notify}
        onComment={onComment && ((id, field) => {
          const child = snap.byId.get(id)
          if (child) onComment(child, field)
        })} />
    </div>
  )
}

const noSubscribe = () => () => {}
const noSnapshot = () => null
