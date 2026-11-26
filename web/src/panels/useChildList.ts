import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { api } from '../api/http'
import type { ItemDto, ResolvedTemplate } from '../api/types'
import type { BizItem } from '../biz/BizContext'
import { makeCellContext, type CellContext } from '../grid/cells'
import { buildColumns, type ColumnDef } from '../grid/columns'
import type { ItemTypeMeta, Meta } from '../meta'
import { ListStore, type ListSnapshot } from '../sync/ListStore'
import type { SocketLike } from '../sync/SyncSocket'
import { useNames } from '../useLookups'

export interface ChildList {
  store: ListStore | null
  snap: ListSnapshot | null
  /** The child template's columns as the parent's 업무 sees them, the parent's own column left out (it is the parent). */
  columns: ColumnDef[] | null
  ctx: CellContext | null
}

/**
 * The list `(child type, parent)` live over its own store: the rows, the columns of the child template as the parent's
 * 업무 sees it (fetched again on a template push), and what the cells need to name ids. 하위 항목 edits it; a document's
 * IO view shows it.
 */
export function useChildList({ socket, projectId, childType, parent, meta, bizList }: {
  socket: SocketLike | null; projectId: number; childType: ItemTypeMeta; parent: ItemDto; meta: Meta; bizList: BizItem[]
}): ChildList {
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
  const { users, systems, systemsShown } = useNames(projectId)
  // No view here to show a column again: those hidden by default stay out.
  const columns = useMemo(
    () => template && template.type === childType.code && systemsShown !== null
      ? buildColumns(meta, template, childType.code, parent.bizId, { system: systemsShown }).filter((c) => c.key !== 'parent' && !c.defaultHidden)
      : null,
    [meta, template, childType.code, parent.bizId, systemsShown],
  )
  const links = snap?.links
  const ctx = useMemo(
    () => (links ? makeCellContext({ kind: 'CHILD', meta, links, bizList, users, systems }) : null),
    [meta, links, bizList, users, systems],
  )
  return { store, snap, columns, ctx }
}

const noSubscribe = () => () => {}
const noSnapshot = () => null
