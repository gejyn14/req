import { useEffect, useMemo, useState } from 'react'
import { api } from '../api/http'
import type { ResolvedLink } from '../api/links'
import type { ItemDto, ResolvedTemplate } from '../api/types'
import { useBiz } from '../biz/BizContext'
import { makeCellContext, refIds, type CellContext } from '../grid/cells'
import { buildColumns, type ColumnDef } from '../grid/columns'
import type { Meta } from '../meta'
import { useNames, useRefs } from '../useLookups'

/**
 * The columns of one item as its own 업무 sees them (every field it may hold), and the cell context to show and edit
 * them: what the 정보 and 이력 tabs work from. `templateVersion` (the store's) fetches the template again.
 */
export function usePanelCells(meta: Meta, projectId: number, item: ItemDto | undefined, links: ResolvedLink[], templateVersion: number): {
  columns: ColumnDef[] | null
  ctx: CellContext | null
  /** The item's type has a co-edited document. */
  document: boolean
} {
  const type = item?.type
  const bizId = item?.bizId ?? null
  const [template, setTemplate] = useState<ResolvedTemplate | null>(null)
  useEffect(() => {
    if (!type) return
    let live = true
    api.get<ResolvedTemplate>(`/api/projects/${projectId}/templates/${type}?biz=${bizId ?? ''}`).then((t) => live && setTemplate(t), () => {})
    return () => {
      live = false
    }
  }, [projectId, type, bizId, templateVersion])
  const { users, systems, systemsShown } = useNames(projectId)
  const columns = useMemo(
    () => (template && type && template.type === type && systemsShown !== null ? buildColumns(meta, template, type, bizId, { system: systemsShown }) : null),
    [meta, template, type, bizId, systemsShown],
  )
  const { bizList } = useBiz()
  const ids = useMemo(() => (item && columns ? refIds([item], columns) : []), [item, columns])
  const refs = useRefs(projectId, ids)
  const kind = meta.itemTypes.find((t) => t.code === type)?.kind ?? 'DELIVERABLE'
  const ctx = useMemo(
    () => makeCellContext({ kind, meta, links, bizList, users, systems, refs }),
    [kind, meta, links, bizList, users, systems, refs],
  )
  return { columns, ctx, document: template?.type === type && template?.document === true }
}
