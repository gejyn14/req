import { api } from '../api/http'

/** A 기획서 in the list, by its newest version (req.deck.DeckService.DeckSummary). */
export interface DeckSummary {
  id: number
  bizId: number
  title: string
  version: number
  slides: number
  drawn: number
  fileName: string
  uploadedBy: string
  uploadedAt: string
}

export interface DeckVersion {
  version: number
  fileName: string
  size: number
  slides: number
  uploadedBy: string
  uploadedAt: string
}

export type SlideState = 'READY' | 'DRAWING' | 'FAILED'

export interface DeckSlide {
  no: number
  title: string
  hidden: boolean
  state: SlideState
}

/** A 기획서 with one version's slides (`shown`); width and height are that version's slide size in points. */
export interface DeckView {
  id: number
  bizId: number
  title: string
  canUpload: boolean
  canDelete: boolean
  /** Newest first. */
  versions: DeckVersion[]
  shown: number
  width: number
  height: number
  slides: DeckSlide[]
}

const form = (file: File, bizId?: number) => {
  const f = new FormData()
  if (bizId != null) f.append('bizId', String(bizId))
  f.append('file', file, file.name)
  return f
}

export const deckApi = {
  list: (projectId: number) => api.get<DeckSummary[]>(`/api/projects/${projectId}/decks`),
  create: (projectId: number, bizId: number, file: File) => api.uploadForm<DeckView>(`/api/projects/${projectId}/decks`, form(file, bizId)),
  view: (id: number, version?: number) => api.get<DeckView>(`/api/decks/${id}${version ? `?version=${version}` : ''}`),
  addVersion: (id: number, file: File) => api.uploadForm<DeckView>(`/api/decks/${id}/versions`, form(file)),
  remove: (id: number) => api.del<void>(`/api/decks/${id}`),
}

export const slideUrl = (id: number, version: number, no: number, kind: 'image' | 'thumb') =>
  `/api/decks/${id}/versions/${version}/slides/${no}/${kind}`

export const fileUrl = (id: number, version: number) => `/api/decks/${id}/versions/${version}/file`

/** The one .pptx among dropped or picked files, or why there is none. */
export function pickPptx(files: readonly File[]): File | string {
  const ppt = files.filter((f) => /\.pptx$/i.test(f.name))
  if (ppt.length === 1) return ppt[0]
  if (ppt.length > 1) return 'PPT 파일은 한 번에 하나씩 올립니다.'
  if (files.some((f) => /\.ppt$/i.test(f.name))) return '예전 형식(.ppt)입니다. PowerPoint에서 .pptx로 저장해 올려 주세요.'
  return 'PowerPoint 파일(.pptx)을 올려 주세요.'
}
