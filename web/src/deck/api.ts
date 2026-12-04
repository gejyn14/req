import { api } from '../api/http'
import type { ListPayload } from '../api/types'

export type DeckKind = 'PPTX' | 'XLSX'

/** The RFP 요구사항 a 기획서 belongs to. */
export interface GoalRef {
  id: number
  code: string
  name: string
}

/** A 기획서 in the list, by its newest version (req.deck.DeckService.DeckSummary); `slides` counts an Excel file's sheets. */
export interface DeckSummary {
  id: number
  bizId: number
  title: string
  kind: DeckKind
  goal: GoalRef | null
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

export interface DeckSheet {
  no: number
  name: string
  hidden: boolean
  rows: number
  cols: number
  /** The sheet was bigger than what was kept. */
  truncated: boolean
}

/** A cell with a value, a formula (`f`), a note (`n`) or a look (`s`, into the sheet's styles; 0 is none). 0-based. */
export interface SheetCell {
  r: number
  c: number
  v: string
  f?: string | null
  n?: string | null
  s: number
}

export interface SheetStyle {
  bold: boolean
  italic: boolean
  color: string | null
  fill: string | null
  align: 'left' | 'center' | 'right' | null
  wrap: boolean
}

/** One sheet as req.deck.WorkbookReader kept it; merges are [first row, first column, last row, last column], widths in pixels. */
export interface SheetGrid {
  widths: number[]
  cells: SheetCell[]
  merges: [number, number, number, number][]
  styles: SheetStyle[]
  hiddenRows: number[]
  hiddenCols: number[]
}

/** A 기획서 with one version's slides or sheets (`shown`); width and height are that version's slide size in points. */
export interface DeckView {
  id: number
  bizId: number
  title: string
  kind: DeckKind
  goal: GoalRef | null
  canUpload: boolean
  canDelete: boolean
  /** Newest first. */
  versions: DeckVersion[]
  shown: number
  width: number
  height: number
  slides: DeckSlide[]
  sheets: DeckSheet[]
}

const form = (file: File, bizId?: number, goalId?: number | null) => {
  const f = new FormData()
  if (bizId != null) f.append('bizId', String(bizId))
  if (goalId != null) f.append('goalId', String(goalId))
  f.append('file', file, file.name)
  return f
}

export const deckApi = {
  list: (projectId: number, goalId?: number) => api.get<DeckSummary[]>(`/api/projects/${projectId}/decks${goalId ? `?goalId=${goalId}` : ''}`),
  create: (projectId: number, bizId: number, file: File, goalId?: number | null) =>
    api.uploadForm<DeckView>(`/api/projects/${projectId}/decks`, form(file, bizId, goalId)),
  setGoal: (id: number, goalId: number | null) => api.put<DeckView>(`/api/decks/${id}/goal`, { goalId }),
  /** The project's live RFP 요구사항, in list order. */
  goals: (projectId: number) =>
    api.get<ListPayload>(`/api/projects/${projectId}/items?type=GOAL`).then((p) => p.items.map((i): GoalRef => ({ id: i.id, code: i.code ?? '', name: i.name ?? '' }))),
  view: (id: number, version?: number) => api.get<DeckView>(`/api/decks/${id}${version ? `?version=${version}` : ''}`),
  addVersion: (id: number, file: File) => api.uploadForm<DeckView>(`/api/decks/${id}/versions`, form(file)),
  remove: (id: number) => api.del<void>(`/api/decks/${id}`),
  sheet: (id: number, version: number, no: number) => api.get<SheetGrid>(`/api/decks/${id}/versions/${version}/sheets/${no}`),
}

export const slideUrl = (id: number, version: number, no: number, kind: 'image' | 'thumb') =>
  `/api/decks/${id}/versions/${version}/slides/${no}/${kind}`

export const fileUrl = (id: number, version: number) => `/api/decks/${id}/versions/${version}/file`

const PLAN = { PPTX: /\.pptx$/i, XLSX: /\.xlsx$/i } as const

/**
 * The one .pptx or .xlsx among dropped or picked files (only `kind` when given, for a 기획서's next 판), or why there is
 * none.
 */
export function pickPlanFile(files: readonly File[], kind?: DeckKind): File | string {
  const ok = files.filter((f) => (kind ? PLAN[kind].test(f.name) : PLAN.PPTX.test(f.name) || PLAN.XLSX.test(f.name)))
  if (ok.length === 1) return ok[0]
  if (ok.length > 1) return '파일은 한 번에 하나씩 올립니다.'
  if (files.some((f) => /\.ppt$/i.test(f.name))) return '예전 형식(.ppt)입니다. PowerPoint에서 .pptx로 저장해 올려 주세요.'
  if (files.some((f) => /\.xls$/i.test(f.name))) return '예전 형식(.xls)입니다. 엑셀에서 .xlsx로 저장해 올려 주세요.'
  if (kind === 'PPTX') return '이 기획서에는 PowerPoint 파일(.pptx)을 올립니다. 엑셀은 새 기획서로 올려 주세요.'
  if (kind === 'XLSX') return '이 기획서에는 엑셀 파일(.xlsx)을 올립니다. PPT는 새 기획서로 올려 주세요.'
  return 'PowerPoint(.pptx)나 엑셀(.xlsx) 파일을 올려 주세요.'
}

export const planAccept = (kind?: DeckKind) => (kind === 'PPTX' ? '.pptx' : kind === 'XLSX' ? '.xlsx' : '.pptx,.xlsx')
