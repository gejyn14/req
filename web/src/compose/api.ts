import { api } from '../api/http'

/** One of GET /api/projects/{p}/items/similar (req.search.SimilarItem): a live requirement like the one being written. */
export interface SimilarItem {
  id: number
  type: string
  code: string
  name: string | null
  status: string | null
  bizId: number | null
  score: number
}

/** The types the composer compares with: a 현업 요구사항 may repeat another's, or one a BA already wrote. */
export const SIMILAR_TYPES = ['BIZ_REQ', 'BA_REQ']

export function similarPath(projectId: number, q: { name: string; text: string }, exclude: number | null): string {
  const params = new URLSearchParams({ types: SIMILAR_TYPES.join(','), name: q.name, text: q.text })
  if (exclude !== null) params.set('exclude', String(exclude))
  return `/api/projects/${projectId}/items/similar?${params}`
}

export const similarApi = {
  similar: (projectId: number, q: { name: string; text: string }, exclude: number | null) =>
    api.get<SimilarItem[]>(similarPath(projectId, q, exclude)),
}
