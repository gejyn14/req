import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { api, ApiError } from '../api/http'
import type { ItemDto, SessionUser } from '../api/types'
import { josa } from '../josa'
import { listRights } from '../permissions'
import type { ListStore } from '../sync/ListStore'
import { seoulText } from '../time'
import { ErrorNote, Loading } from '../ui/State'
import { useNames } from '../useLookups'

/** Where a list opens on its 휴지통 (ListPage reads it). */
export const trashPath = (type: string) => `/lists/${encodeURIComponent(type)}?deleted=1`

/**
 * An item its store no longer has. In the 휴지통: what it was, who moved it there and when, 되살리기 for whoever may,
 * and the list's 휴지통. Gone for good (or never there): says so.
 */
export function GoneItem({ store, itemId, projectId, typeLabel, signOff, me, onFound }: {
  store: ListStore
  itemId: number
  projectId: number
  typeLabel: string
  signOff?: string | null
  me: SessionUser | null
  /** The item as the server still has it, deleted: the panel's header names it. */
  onFound: (item: ItemDto) => void
}) {
  const [item, setItem] = useState<ItemDto | null | undefined>(undefined)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const { users } = useNames(projectId)
  useEffect(() => {
    let live = true
    api.get<ItemDto>(`/api/items/${itemId}`).then(
      (it) => {
        if (!live) return
        setItem(it)
        onFound(it)
      },
      (e) => live && setItem(e instanceof ApiError && e.status === 404 ? null : undefined),
    )
    return () => {
      live = false
    }
  }, [itemId, onFound])

  if (item === undefined) return <Loading />
  if (item === null) return <ErrorNote>없는 항목입니다. 주소가 잘렸거나 항목이 완전히 지워졌을 수 있습니다.</ErrorNote>
  const who = users.get(item.updatedBy)
  const when = seoulText(item.updatedAt).slice(5)
  const may = !!me && listRights(me, item.type, signOff).restore(item)
  const restore = () => {
    const op = store.applyBatch({ restores: [itemId] })
    if (op === null) return
    setBusy(true)
    setError(null)
    const off = store.onSettled((done, refused, _codes, messages) => {
      if (done !== op) return
      off()
      setBusy(false)
      if (refused > 0) setError(messages[0] ?? '되살리지 못했습니다. 잠시 뒤 다시 해 보세요.')
      // A store of this item alone never loaded its links: it loads again, now that there is an item to load.
      else if (store.itemId !== null) void store.refetch()
    })
  }
  return (
    <div className="gone">
      <p>
        이 {typeLabel}{josa(typeLabel, '은/는')} 휴지통에 있습니다.{' '}
        {who && when && <span className="meta">{who}님이 {when}에 옮겼습니다.</span>}
      </p>
      {error && <ErrorNote>{error}</ErrorNote>}
      <div className="goneacts">
        {may && <button type="button" className="btn primary" disabled={busy} onClick={restore}>되살리기</button>}
        <Link className="btn" to={trashPath(item.type)}>{typeLabel} 휴지통 보기</Link>
      </div>
    </div>
  )
}
