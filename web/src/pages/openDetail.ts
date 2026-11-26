import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { api } from '../api/http'
import type { ResolvedTemplate } from '../api/types'
import type { GridHandle, GridSpot } from '../grid/Grid'
import type { CommentCompose } from '../panels/CommentsTab'
import type { DetailTab } from '../panels/DetailPanel'

/** An item a list shows in detail: on which tab, 연결 보기 from which item, a composer for which cell. */
export interface DetailTarget {
  type: string
  itemId: number
  tab: DetailTab | null
  traceRoot?: number
  /** Changes on every chip click, so 연결 보기 starts again at the chip's item. */
  traceKey: number
  comment?: CommentCompose
}

/** What the item page reads of the state a list opened it with (ItemPage); a comment never goes there. */
export type ItemPageState = Pick<DetailTarget, 'tab' | 'traceRoot' | 'traceKey'>

/**
 * Where a list shows an item in detail. A comment (댓글, with or without a composer) is written beside the list, in its
 * drawer, whatever the item. Otherwise an item whose type has a document (화면, 프로세스명세서) opens on its own page in
 * this window, which has every tab, 그림 too, and any other opens in the drawer. `leaving` runs first, so going back
 * returns to where the list was. `listDocument`: whether the list's own type has a document, null while unknown;
 * another type's template is asked.
 */
export function useOpenDetail({ projectId, listType, listDocument, drawer, leaving }: {
  projectId: number | undefined
  listType: string
  listDocument: boolean | null
  drawer: (t: DetailTarget) => void
  leaving: () => void
}): (t: DetailTarget) => void {
  const navigate = useNavigate()
  const latest = useRef({ projectId, listType, listDocument, drawer, leaving })
  latest.current = { projectId, listType, listDocument, drawer, leaving }
  return useCallback((t: DetailTarget) => {
    const { projectId: p, listType: own, listDocument: known } = latest.current
    const go = (page: boolean) => {
      if (!page) return latest.current.drawer(t)
      latest.current.leaving()
      const state: ItemPageState = { tab: t.tab, traceRoot: t.traceRoot, traceKey: t.traceKey }
      navigate(`/items/${t.itemId}`, { state })
    }
    if (t.tab === 'comments') return go(false)
    if (t.type === own && known !== null) return go(known)
    if (p === undefined) return go(false)
    api.get<ResolvedTemplate>(`/api/projects/${p}/templates/${t.type}?biz=`).then((x) => go(x.document === true), () => go(false))
  }, [navigate])
}

const SPOT = 'req.listSpot:'

/**
 * A list's spot (its active cell and scroll), kept per list address for this tab: kept when the list is left (for an
 * item's page, another list in the sidebar, anywhere), given back once its rows show the next time that list opens, by
 * the browser's back or by the sidebar. A change of the address in place (a scope chip, 내 것만) is not an opening.
 * Returns the keep, for a leave that starts here.
 */
export function useListSpot(grid: RefObject<GridHandle | null>, shown: boolean): () => void {
  const location = useLocation()
  const entry = `${location.pathname}${location.search}`
  const entryRef = useRef(entry)
  entryRef.current = entry
  const pending = useRef<GridSpot | null | undefined>(undefined)
  if (pending.current === undefined) pending.current = read(entry)
  useLayoutEffect(() => {
    const spot = pending.current
    if (!shown || !spot || !grid.current) return
    pending.current = null
    grid.current.restore(spot)
  })
  const keep = useCallback(() => {
    const spot = grid.current?.spot()
    if (!spot) return
    try {
      sessionStorage.setItem(SPOT + entryRef.current, JSON.stringify(spot))
    } catch {
      // no storage: the list opens at its top
    }
  }, [grid])
  useLayoutEffect(() => keep, [keep])
  return keep
}

function read(entry: string): GridSpot | null {
  try {
    const s = sessionStorage.getItem(SPOT + entry)
    return s ? (JSON.parse(s) as GridSpot) : null
  } catch {
    return null
  }
}
