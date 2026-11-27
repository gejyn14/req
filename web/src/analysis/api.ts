import { api } from '../api/http'
import type { AnalysisMark, ItemDto, SessionUser } from '../api/types'
import { canSetAside } from '../permissions'
import type { Problem } from './read'

/** A 현행 분석 run (req.analysis.AnalysisService.RunView). INVALID: the check found problems and nothing was written. */
export interface AnalysisRun {
  id: number
  fileName: string
  label: string
  state: 'INVALID' | 'QUEUED' | 'RUNNING' | 'DONE' | 'FAILED'
  /** items, links, documents: the pass running now. */
  phase: string
  total: number
  done: number
  startedAt: string
  finishedAt: string | null
  userName: string
  /** What the run did (so far), and `warnings`: what it could not write, up to 200. */
  summary: (Partial<Record<SummaryKey, number>> & { warnings?: string[] }) | null
  /** The first 200; 오류 목록 받기 gives them all. */
  problems: Problem[]
  error: string | null
}

export type SummaryKey = 'created' | 'updated' | 'proposed' | 'unchanged' | 'links' | 'documents' | 'versions'

/** One item's mark for the 상세 (AnalysisService.ItemMark): `fields` the import wrote and the item still holds. */
export interface ItemMark {
  unreviewed: boolean
  run: string
  reviewedAt: string | null
  reviewedBy: string | null
  fields: string[]
  /** By field address; `document` is {version, name}: a named version of the document. */
  proposals: Record<string, unknown>
  document: boolean
  canReview: boolean
}

/** A document version a rerun kept beside a document someone wrote in (AnalysisRepository.Named). */
export interface NamedVersion {
  id: number
  name: string
  madeByName: string
  madeAt: string
  bytes: number
}

export const analysisApi = {
  upload: (projectId: number, body: Blob) => api.postBlob<AnalysisRun>(`/api/projects/${projectId}/analysis`, body),
  runs: (projectId: number) => api.get<AnalysisRun[]>(`/api/projects/${projectId}/analysis`),
  run: (id: number) => api.get<AnalysisRun>(`/api/analysis/${id}`),
  resume: (id: number) => api.post<AnalysisRun>(`/api/analysis/${id}/resume`),
  errors: (id: number) => api.get<Blob>(`/api/analysis/${id}/errors`),
  review: (projectId: number, ids: number[]) => api.post<{ reviewed: number }>(`/api/projects/${projectId}/analysis/review`, { ids }),
  apply: (itemId: number, field: string) => api.post<void>(`/api/items/${itemId}/analysis/apply`, { field }),
  dismiss: (itemId: number, field: string) => api.post<void>(`/api/items/${itemId}/analysis/dismiss`, { field }),
  /** Undefined when no import wrote or proposed anything of the item. */
  mark: (itemId: number) => api.get<ItemMark | undefined>(`/api/items/${itemId}/analysis`),
  named: (itemId: number) => api.get<NamedVersion[]>(`/api/items/${itemId}/document/named`),
  namedData: (itemId: number, id: number) => api.get<Blob>(`/api/items/${itemId}/document/named/${id}`),
}

export const AI_MARK = 'AI 작성 · 검토 전'

/** A proposed value in a line of text: codes joined, a rich text's words, a document's version name. */
export function proposalText(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (Array.isArray(value)) return value.map(String).join(', ')
  if (typeof value === 'object') {
    const v = value as Record<string, unknown>
    if (typeof v.name === 'string' && 'version' in v) return `문서 버전 ${v.name}`
    return plainText(v)
  }
  return String(value)
}

function plainText(node: Record<string, unknown>): string {
  if (typeof node.text === 'string') return node.text
  const content = Array.isArray(node.content) ? (node.content as Record<string, unknown>[]) : []
  return content.map(plainText).join(node.type === 'doc' ? ' ' : '')
}

/** 검토 완료 of selected rows: those not reviewed yet, of a 업무 the user is a BA of (ADMIN: any). */
export function reviewableIds(selected: readonly number[], marks: ReadonlyMap<number, AnalysisMark>, items: ReadonlyMap<number, ItemDto>,
  user: SessionUser): number[] {
  return selected.filter((id) => {
    const it = items.get(id)
    return marks.get(id)?.unreviewed === true && it !== undefined && canSetAside(user, it.bizId)
  })
}
