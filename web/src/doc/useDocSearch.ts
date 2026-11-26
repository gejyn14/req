import { useEffect, useState } from 'react'
import { api } from '../api/http'
import type { ItemRef } from '../api/types'
import { SEARCH_DEBOUNCE_MS } from '../search/useSearch'

/** GET /api/projects/{p}/documents/search (req.doc.DocService.Hit): an item whose document holds the text. */
export interface DocHit {
  item: ItemRef
  parentCode: string | null
  snippet: string
}

/**
 * The items whose co-edited document holds `query`, as the search box's 문서 part: like useSearch, after the same
 * pause, only the latest answer kept. A failure shows nothing rather than an error beside the main search's.
 */
export function useDocSearch(projectId: number | undefined, query: string, enabled: boolean): DocHit[] {
  const q = query.trim()
  const [hits, setHits] = useState<DocHit[]>([])
  const active = enabled && q !== '' && projectId !== undefined
  useEffect(() => {
    if (!active || projectId === undefined) {
      setHits([])
      return
    }
    let live = true
    const timer = setTimeout(() => {
      api.get<DocHit[]>(`/api/projects/${projectId}/documents/search?q=${encodeURIComponent(q)}`).then(
        (h) => live && setHits(h),
        () => live && setHits([]),
      )
    }, SEARCH_DEBOUNCE_MS)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [active, projectId, q])
  return hits
}
