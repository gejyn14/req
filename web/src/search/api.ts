import { api } from '../api/http'
import type { ItemRef } from '../api/types'

/** req.search.ItemHit: `parentCode` is the owning item's code for a child type. `snippet` is plain text around the match. */
export interface ItemHit {
  item: ItemRef
  parentCode: string | null
  snippet: string
}

/** req.search.CommentHit: `snippet` is the raw comment text, mention tokens included; render it with MentionText. */
export interface CommentHit {
  commentId: number
  threadId: number
  item: ItemRef
  parentCode: string | null
  snippet: string
}

export interface SearchResult {
  items: ItemHit[]
  comments: CommentHit[]
}

export interface SearchOptions {
  /** Item types to look in; none: all. */
  types?: readonly string[]
  limit?: number
  /** false: items only (the link picker). */
  comments?: boolean
}

/** GET /api/projects/{p}/search: items, and comments unless `comments` is false. */
export function searchProject(projectId: number, q: string, o: SearchOptions = {}): Promise<SearchResult> {
  const p = new URLSearchParams({ q })
  if (o.types?.length) p.set('types', o.types.join(','))
  if (o.limit) p.set('limit', String(o.limit))
  if (o.comments === false) p.set('comments', 'false')
  return api.get<SearchResult>(`/api/projects/${projectId}/search?${p}`)
}
