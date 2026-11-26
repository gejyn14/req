import { useEffect, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { askLabels, knownLabel, onLabels } from '../lookups'
import { GONE_ITEM } from '../richtext/value'

/**
 * An item named in a comment: its live code, name and status by id, `삭제된 항목` once there is no live item, and what
 * the writer saw only until the item is known. `link`: it opens the item (not inside a row that opens something else).
 */
export function ItemChip({ projectId, id, label, link = false }: { projectId: number | null; id: number; label: string; link?: boolean }) {
  const l = useSyncExternalStore(onLabels, () => (projectId === null ? undefined : knownLabel(projectId, id)))
  useEffect(() => {
    if (projectId !== null) askLabels(projectId, [id])
  }, [projectId, id])
  if (l === null) return <span className="mchip gone">{GONE_ITEM}</span>
  if (l === undefined) return <span className="mchip wait">#{label}</span>
  const body = (
    <>
      <span className="tcode">{l.code}</span>
      {l.name && ` ${l.name}`}
      {l.status && <> <span className="tstatus">{l.status}</span></>}
    </>
  )
  return link ? <Link className="mchip" to={`/items/${id}`}>{body}</Link> : <span className="mchip">{body}</span>
}
