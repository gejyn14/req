import { api } from '../../api/http'

/** One spreadsheet column (0 = A) and what it fills: a field address, `parent`, or a mark column `fields.<key>=<choice>`. */
export interface ColumnMap {
  col: number
  target: string
}

/** How to read an upload (req.excel.ImportRequest). `sheet` -1 reads every sheet; `headerRow` 0 means none. */
export interface ImportRequest {
  sheet: number
  headerRow: number
  dataStartRow: number
  type: string
  mapping: ColumnMap[]
  matchOnCode: boolean
  createMissing: boolean
  defaults: Record<string, unknown>
  skipIfContains: string | null
  preset: string | null
}

/** One sheet of an upload; `sample` is rows 1 to 20 as text, each `colCount` wide. */
export interface SheetInfo {
  index: number
  name: string
  rowCount: number
  colCount: number
  sample: string[][]
}

/** POST /api/projects/{p}/imports (req.excel.ImportUpload). */
export interface ImportUpload {
  importId: string
  fileName: string
  sheets: SheetInfo[]
  suggested: ImportRequest | null
  suggestedName: string | null
}

export type RowAction = 'CREATE' | 'UPDATE' | 'SKIP' | 'ERROR'

export interface RowError {
  target: string | null
  code: string
  message: string
}

/**
 * One row of a preview; `changes` maps a target to [old, new] as display text. `linksAdded`, `linksRemoved`: the links its
 * link cells make and remove (a link cell is the item's whole set of its column's links).
 */
export interface PreviewRow {
  sheet: number
  rowNum: number
  action: RowAction
  code: string | null
  changes: Record<string, [string | null, string | null]>
  errors: RowError[]
  note: string | null
  linksAdded?: number
  linksRemoved?: number
}

export interface Summary {
  create: number
  update: number
  skip: number
  error: number
  linksAdded?: number
  linksRemoved?: number
}

export interface ImportPreview {
  rows: PreviewRow[]
  summary: Summary
  /** Rows of a 화면설명 import whose code is no screen of the list: read past, counted in `summary.skip`, not listed. */
  notListed: number
}

export interface ImportResult {
  summary: Summary
  batchId: string | null
  errors: PreviewRow[]
  /** The rows left out as a workbook with why (GET /api/imports/{id}/file); null without any. */
  errorFile: string | null
}

export interface SavedMapping {
  name: string
  request: ImportRequest
  updatedAt: string
}

export const PRESETS = [
  { name: 'WINGS_SCREEN_LIST', label: 'WINGS 전체화면목록' },
  { name: 'WINGS_SCREEN_INFO', label: 'WINGS 화면설명' },
] as const

export type PresetName = (typeof PRESETS)[number]['name']

export const importApi = {
  upload: (projectId: number, type: string, file: File) =>
    api.upload<ImportUpload>(`/api/projects/${projectId}/imports?type=${encodeURIComponent(type)}`, file),
  preset: (id: string, preset: PresetName, sheet: number) => api.post<ImportRequest>(`/api/imports/${id}/preset`, { preset, sheet }),
  preview: (id: string, r: ImportRequest) => api.post<ImportPreview>(`/api/imports/${id}/preview`, r),
  commit: (id: string, r: ImportRequest) => api.post<ImportResult>(`/api/imports/${id}/commit`, r),
  saveMapping: (id: string, name: string, request: ImportRequest) =>
    api.post<SavedMapping>(`/api/imports/${id}/mappings`, { name, request }),
  mappings: (projectId: number, type: string) =>
    api.get<SavedMapping[]>(`/api/projects/${projectId}/import-mappings?type=${encodeURIComponent(type)}`),
}
