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

export type SummaryKey = 'created' | 'updated' | 'proposed' | 'deletions' | 'unchanged' | 'links' | 'documents' | 'versions'

/** One item's mark for the 상세 (AnalysisService.ItemMark): `fields` the import wrote and the item still holds. */
export interface ItemMark {
  unreviewed: boolean
  run: string
  reviewedAt: string | null
  reviewedBy: string | null
  fields: string[]
  /**
   * By field address; `document` is {version, name}: a named version of the document. A 삭제 제안 is `delete` ({run}:
   * the item or row is gone from that run's file) or `delete:<link column>` (the codes of links the import made that the
   * file no longer names).
   */
  proposals: Record<string, unknown>
  document: boolean
  canReview: boolean
  /** With a `delete` proposal: what the item is linked to now. */
  linked: { what: string; code: string; name: string }[]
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
  /** What 삭제 제안 받아들이기 of the rows would take: those with one, and the links that go with them to 휴지통. */
  deletionsPreview: (projectId: number, ids: number[]) =>
    api.post<{ items: number; links: number }>(`/api/projects/${projectId}/analysis/deletions/preview`, { ids }),
  acceptDeletions: (projectId: number, ids: number[]) =>
    api.post<{ deleted: number; links: number }>(`/api/projects/${projectId}/analysis/deletions`, { ids }),
  /** Undefined when no import wrote or proposed anything of the item. */
  mark: (itemId: number) => api.get<ItemMark | undefined>(`/api/items/${itemId}/analysis`),
  named: (itemId: number) => api.get<NamedVersion[]>(`/api/items/${itemId}/document/named`),
  namedData: (itemId: number, id: number) => api.get<Blob>(`/api/items/${itemId}/document/named/${id}`),
}

export const AI_MARK = 'AI 작성 · 검토 전'

/** The proposal of an item or row the newer 현행 분석 no longer has. */
export const DELETE = 'delete'

/** The link column of a 삭제 제안 of links (`delete:link:USES:out`), else null. */
export function deletedLinks(address: string): string | null {
  return address.startsWith(`${DELETE}:`) ? address.slice(DELETE.length + 1) : null
}

/** A proposed value in a line of text: codes joined, a rich text's words, a document's version name. */
export function proposalText(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (Array.isArray(value)) return value.map(String).join(', ')
  if (typeof value === 'object') {
    const v = value as Record<string, unknown>
    if (typeof v.name === 'string' && 'version' in v) return `문서 버전 ${v.name}`
    if (typeof v.run === 'string') return `${v.run}에 없습니다`
    return plainText(v)
  }
  return String(value)
}

function plainText(node: Record<string, unknown>): string {
  if (typeof node.text === 'string') return node.text
  const content = Array.isArray(node.content) ? (node.content as Record<string, unknown>[]) : []
  return content.map(plainText).join(node.type === 'doc' ? ' ' : '')
}

/** 삭제 제안 받아들이기 of selected rows: those with one, of a 업무 the user is a BA of (ADMIN: any). */
export function deletableIds(selected: readonly number[], marks: ReadonlyMap<number, AnalysisMark>, items: ReadonlyMap<number, ItemDto>,
  user: SessionUser): number[] {
  return selected.filter((id) => {
    const it = items.get(id)
    return marks.get(id)?.proposals[DELETE] !== undefined && it !== undefined && canSetAside(user, it.bizId)
  })
}

/** 검토 완료 of selected rows: those not reviewed yet, of a 업무 the user is a BA of (ADMIN: any). */
export function reviewableIds(selected: readonly number[], marks: ReadonlyMap<number, AnalysisMark>, items: ReadonlyMap<number, ItemDto>,
  user: SessionUser): number[] {
  return selected.filter((id) => {
    const it = items.get(id)
    return marks.get(id)?.unreviewed === true && it !== undefined && canSetAside(user, it.bizId)
  })
}
