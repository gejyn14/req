import { useMemo, useRef } from 'react'
import type { ItemDto } from '../api/types'
import { useAuth } from '../auth/AuthContext'
import { useBiz } from '../biz/BizContext'
import type { GridList } from '../grid/actions'
import { Grid, type GridHandle } from '../grid/Grid'
import type { ItemTypeMeta, Meta } from '../meta'
import { listRights } from '../permissions'
import { useNotify, useSync } from '../sync/SyncContext'
import { ErrorNote, Loading } from '../ui/State'
import { useChildList } from './useChildList'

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
  const { bizList } = useBiz()
  const { store, snap, columns, ctx } = useChildList({ socket, projectId, childType, parent, meta, bizList })
  const list = useMemo<GridList>(() => ({ type: childType.code, parent: parent.id, child: true, bizId: parent.bizId }), [childType.code, parent.id, parent.bizId])
  const { user } = useAuth()
  const rights = useMemo(() => (user ? listRights(user, childType.code) : undefined), [user, childType.code])
  const grid = useRef<GridHandle>(null)

  if (!store || !snap || !snap.loaded || !columns || !ctx) return <Loading>하위 항목을 불러오는 중…</Loading>
  return (
    <div className="childtab">
      <div className="tabbar">
        <span className="meta">{childType.label} {snap.items.length.toLocaleString('ko-KR')}건</span>
        <div className="grow" />
        {rights?.create(parent.bizId) && <button type="button" className="btn sm" onClick={() => grid.current?.insertRow()}>행 추가</button>}
      </div>
      {snap.error && <ErrorNote>{snap.error}</ErrorNote>}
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

