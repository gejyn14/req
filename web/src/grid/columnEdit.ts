import { api } from '../api/http'
import type { FieldDef, FieldType, SessionUser } from '../api/types'
import { can } from '../permissions'
import type { ColumnDef } from './columns'

/** The types a column can be made with in the grid (no item references, no rich text). */
export const COLUMN_TYPES: FieldType[] = ['TEXT', 'LONG_TEXT', 'NUMBER', 'DATE', 'SELECT', 'MULTI_SELECT', 'USER', 'BOOLEAN']

/** The one type each type may become in the grid: every value it holds stays a value (TemplateService.keepsValues). */
export const SAFE_TYPE: Partial<Record<FieldType, FieldType>> = { TEXT: 'LONG_TEXT', SELECT: 'MULTI_SELECT' }

export const TYPE_REFUSED = '짧은 글은 긴 글로, 선택은 다중 선택으로만 바꿀 수 있습니다.'

/** ADMIN, and a BA who holds the 업무 (assigned to it or to one above it). */
export const canManageBiz = (user: SessionUser | null | undefined, bizId: number) =>
  !!user && (user.role === 'ADMIN' || (user.role === 'BA' && user.bizIds.includes(bizId)))

/** Whether the user may rename the column, edit its choices and change its type in the grid. */
export function canEditColumn(user: SessionUser | null | undefined, col: ColumnDef): boolean {
  if (col.kind !== 'field' || !col.key.startsWith('fields.')) return false
  return col.bizId != null ? canManageBiz(user, col.bizId) : can(user, 'PROJECT_SETTINGS')
}

/**
 * Where a column made from the grid goes: the 업무 chosen (its BA or ADMIN, as 열 추가), or the whole project for one who
 * sets the project (전체). Null where the user may not add one.
 */
export function addColumnScope(user: SessionUser | null | undefined, bizId: number | null): { bizId: number | null } | null {
  if (bizId !== null) return canManageBiz(user, bizId) ? { bizId } : null
  return can(user, 'PROJECT_SETTINGS') ? { bizId: null } : null
}

const keyOf = (col: ColumnDef) => col.key.slice('fields.'.length)
const bizBase = (projectId: number, type: string) => `/api/projects/${projectId}/templates/${type}/biz-fields`
const adminBase = (projectId: number, type: string) => `/api/admin/projects/${projectId}/templates/${type}/fields`

/** The grid's column changes, through /biz-fields for a 업무's column and the project's template for the others. */
export const columnApi = {
  add(projectId: number, type: string, bizId: number | null, label: string, fieldType: FieldType, choices: string[]): Promise<FieldDef> {
    const options = fieldType === 'SELECT' || fieldType === 'MULTI_SELECT' ? { choices } : {}
    return bizId !== null
      ? api.post<FieldDef>(`${bizBase(projectId, type)}?biz=${bizId}`, { label, type: fieldType, options })
      : api.post<FieldDef>(adminBase(projectId, type), { label, type: fieldType, options, required: false, bizId: null })
  },
  /** A new name or new choices; what is not given stays. */
  update(projectId: number, type: string, col: ColumnDef, change: { label?: string; choices?: string[] }): Promise<FieldDef> {
    const label = change.label ?? col.label
    const options = change.choices ? { choices: change.choices } : undefined
    return col.bizId != null
      ? api.patch<FieldDef>(`${bizBase(projectId, type)}/${keyOf(col)}?biz=${col.bizId}`, { label, ...(options ? { options } : {}) })
      : api.patch<FieldDef>(`${adminBase(projectId, type)}/${keyOf(col)}`, { label, ...(options ? { options } : {}), required: col.required })
  },
  changeType(projectId: number, type: string, col: ColumnDef, fieldType: FieldType): Promise<FieldDef> {
    return col.bizId != null
      ? api.post<FieldDef>(`${bizBase(projectId, type)}/${keyOf(col)}/type?biz=${col.bizId}`, { fieldType })
      : api.post<FieldDef>(`${adminBase(projectId, type)}/${keyOf(col)}/type`, { fieldType })
  },
}
