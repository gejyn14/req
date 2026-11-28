import { useEffect, useState } from 'react'
import { searchProject, type SearchOptions, type SearchResult } from './api'

/** A keystroke waits this long for the next before the search runs. */
export const SEARCH_DEBOUNCE_MS = 200

export interface UseSearchOptions extends SearchOptions {
  /** false: no search, no result (a closed list). */
  enabled?: boolean
}

/**
 * The search for `query`, 200ms after the last change; a blank query or `enabled: false` asks nothing. The previous
 * result stays while the next is on its way, and only the answer to the latest query is kept.
 */
export function useSearch(projectId: number | undefined, query: string, o: UseSearchOptions = {}) {
  const q = query.trim()
  const { enabled = true, limit, comments, first, documents } = o
  const typesKey = o.types?.join(',') ?? ''
  const leadKey = o.lead?.join(',') ?? ''
  const [result, setResult] = useState<SearchResult | null>(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const active = enabled && q !== '' && projectId !== undefined
  useEffect(() => {
    if (!active || projectId === undefined) {
      setResult(null)
      setPending(false)
      setError(null)
      return
    }
    let live = true
    setPending(true)
    const timer = setTimeout(() => {
      searchProject(projectId, q, {
        types: typesKey ? typesKey.split(',') : undefined, limit, comments, lead: leadKey ? leadKey.split(',') : undefined, first, documents,
      }).then(
        (r) => {
          if (!live) return
          setResult(r)
          setError(null)
          setPending(false)
        },
        () => {
          if (!live) return
          setError('검색하지 못했습니다. 잠시 뒤 다시 해 보세요.')
          setPending(false)
        },
      )
    }, SEARCH_DEBOUNCE_MS)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [active, projectId, q, typesKey, limit, comments, leadKey, first, documents])
  return { result, pending, error }
}
