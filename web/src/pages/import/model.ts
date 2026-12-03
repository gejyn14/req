import type { ResolvedTemplate, SessionUser } from '../../api/types'
import type { BizItem } from '../../biz/BizContext'
import type { SystemRef } from '../../lookups'
import { buildColumns } from '../../grid/columns'
import type { ItemTypeMeta, Meta } from '../../meta'
import { canCreate } from '../../permissions'
import type { ColumnMap, ImportRequest, PreviewRow, RowAction, SheetInfo } from './api'

/** 0 → A, 25 → Z, 26 → AA, as Excel names columns. */
export function columnLetter(index: number): string {
  let n = index + 1
  let s = ''
  while (n > 0) {
    const r = (n - 1) % 26
    s = String.fromCharCode(65 + r) + s
    n = Math.floor((n - 1) / 26)
  }
  return s
}

/** A → 0, AA → 26; null for anything that is not column letters. */
export function columnIndex(letters: string): number | null {
  const s = letters.trim().toUpperCase()
  if (!/^[A-Z]{1,3}$/.test(s)) return null
  let n = 0
  for (const ch of s) n = n * 26 + (ch.charCodeAt(0) - 64)
  return n - 1
}

/**
 * Whether the user may add items of the type somewhere (canCreate with no 업무 named): the wizard is offered then; the
 * server still checks every row.
 */
export function canImport(user: SessionUser | null | undefined, type: ItemTypeMeta | undefined): boolean {
  return !!user && !!type && canCreate(user, type.code, null)
}

/** The 업무 the user may add items of the type to: what the 기본 업무 of an import may be. */
export function bizChoices(user: SessionUser | null | undefined, list: BizItem[], type: string): BizItem[] {
  if (!user) return []
  switch (user.role) {
    case 'ADMIN':
      return list
    case 'BUSINESS':
      if (type === 'BIZ_REQ') return list
      return ['BA_REQ', 'SCREEN', 'SCREEN_IO', 'RULE'].includes(type) ? list.filter((b) => user.bizIds.includes(b.id)) : []
    case 'BA':
      return type === 'GOAL' ? list : list.filter((b) => user.bizIds.includes(b.id))
    case 'DEV':
      return ['GOAL', 'BIZ_REQ', 'BA_REQ'].includes(type) ? [] : list.filter((b) => user.bizIds.includes(b.id))
    default:
      return []
  }
}

/**
 * A saved or suggested mapping made fit for this user: a 기본 업무 they may not add to (another user's 업무) or a 기본 현행
 * 시스템 the project no longer has is dropped, each with a notice. A 업무 or 시스템 named by text becomes its id, so the
 * selects show it.
 */
export function usableDefaults(
  r: ImportRequest, choices: readonly BizItem[], bizList: readonly BizItem[], systems: readonly SystemRef[],
): { request: ImportRequest; notices: string[] } {
  const defaults = { ...r.defaults }
  const notices: string[] = []
  const biz = defaults.biz
  if (biz !== undefined && biz !== null && biz !== '') {
    const text = String(biz).trim()
    const is = (b: BizItem) => (typeof biz === 'number' ? b.id === biz : b.code === text || b.name === text)
    const usable = choices.find(is)
    if (usable) {
      defaults.biz = usable.id
    } else {
      notices.push(`저장된 매핑의 기본 업무(${bizList.find(is)?.name ?? (typeof biz === 'number' ? `#${biz}` : text)})는 사용할 수 없어 비웠습니다.`)
      delete defaults.biz
    }
  }
  const system = defaults.system
  if (system !== undefined && system !== null && system !== '') {
    const text = String(system).trim()
    const there = systems.find((s) => (typeof system === 'number' ? s.id === system : s.name === text))
    if (there) {
      defaults.system = there.id
    } else {
      notices.push(`저장된 매핑의 기본 현행 시스템(${typeof system === 'number' ? `#${system}` : text})은 더 이상 없어 비웠습니다.`)
      delete defaults.system
    }
  }
  return { request: { ...r, defaults }, notices }
}

/**
 * What a column can fill. `mark`: one choice of a multi-select, set by a check mark in the cell. `link`: a link column,
 * whose cell is the item's whole set of the column's links by code (blank: left as it is).
 */
export interface ImportTarget {
  target: string
  label: string
  required?: boolean
  mark?: boolean
  link?: boolean
}

/**
 * The targets of the list, with its column labels (grid/columns.ts): code, name, a child's parent, 업무 (not for a
 * child), 현행 시스템, 구분, 담당자, 상태, the template fields visible under `bizId`, after each multi-select one mark
 * target per choice, and the link columns.
 */
export function importTargets(meta: Meta, template: ResolvedTemplate, type: string, bizId: number | null): ImportTarget[] {
  const out: ImportTarget[] = []
  for (const c of buildColumns(meta, template, type, bizId)) {
    if (c.kind === 'core') {
      if (c.key === 'rowNum' || (c.key === 'biz' && c.readOnly)) continue
      out.push({ target: c.key === 'originLabel' ? 'origin' : c.key, label: c.label })
    } else if (c.kind === 'field') {
      out.push({ target: c.key, label: c.label, required: c.required })
      if (c.fieldType === 'MULTI_SELECT') {
        for (const choice of c.choices ?? []) out.push({ target: `${c.key}=${choice}`, label: `${c.label}: ${choice} (표시)`, mark: true })
      }
    } else if (c.kind === 'link') {
      out.push({ target: c.key, label: c.label, link: true })
    }
  }
  return out
}

/** The first column mapped to the target, or null. */
export function columnOf(mapping: ColumnMap[], target: string): number | null {
  return mapping.find((m) => m.target === target)?.col ?? null
}

/** The mapping with the target on that one column (null: on none); the other targets stay as they were. */
export function withColumn(mapping: ColumnMap[], target: string, col: number | null): ColumnMap[] {
  const at = mapping.findIndex((m) => m.target === target)
  const rest = mapping.filter((m) => m.target !== target)
  if (col === null) return rest
  const next = { col, target }
  if (at < 0) return [...rest, next]
  return [...rest.slice(0, at), next, ...rest.slice(at)]
}

/** A request to start from: sheet 1, header in row 1, data from row 2, match on code, add the missing. */
export function startRequest(type: string): ImportRequest {
  return { sheet: 0, headerRow: 1, dataStartRow: 2, type, mapping: [], matchOnCode: true, createMissing: true, defaults: {},
    skipIfContains: null, preset: null }
}

export type PreviewFilter = 'ALL' | RowAction

export const ACTION_LABELS: Record<RowAction, string> = { CREATE: '추가', UPDATE: '갱신', SKIP: '건너뜀', ERROR: '오류' }

/** The rows shown under the filter: errors first, otherwise in file order. */
export function orderRows(rows: readonly PreviewRow[], filter: PreviewFilter): PreviewRow[] {
  if (filter !== 'ALL') return rows.filter((r) => r.action === filter)
  return [...rows.filter((r) => r.action === 'ERROR'), ...rows.filter((r) => r.action !== 'ERROR')]
}

/** "3행", or "시트명 3행" when the import reads several sheets. */
export function rowPlace(row: PreviewRow, sheets: readonly SheetInfo[], multiSheet: boolean): string {
  if (!multiSheet) return `${row.rowNum}행`
  const name = sheets.find((s) => s.index === row.sheet)?.name ?? `${row.sheet + 1}번째 시트`
  return `${name} ${row.rowNum}행`
}

/** "화면명: 전표입력 → 전표 입력" for an update, "화면명: 전표입력" for a new row. */
export function changeLines(row: PreviewRow, labels: ReadonlyMap<string, string>): string[] {
  const links = linkCounts(row.linksAdded ?? 0, row.linksRemoved ?? 0, ', ')
  return [...(links ? [links] : []), ...Object.entries(row.changes).map(([target, [old, next]]) => {
    const label = labels.get(target) ?? target
    if (row.action === 'CREATE') return `${label}: ${next ?? ''}`
    return `${label}: ${old ?? '(빈 값)'} → ${next ?? '(빈 값)'}`
  })]
}

/** "연결 추가 3, 연결 삭제 1", leaving out a zero; '' for none. */
export function linkCounts(added: number, removed: number, sep: string): string {
  return [added ? `연결 추가 ${added.toLocaleString('ko-KR')}` : '', removed ? `연결 삭제 ${removed.toLocaleString('ko-KR')}` : '']
    .filter(Boolean).join(sep)
}

/** The header cells of the request's sheet (the first one when it reads every sheet), by column. */
export function headerCells(sheets: readonly SheetInfo[], r: ImportRequest): string[] {
  const s = sheets.find((x) => x.index === Math.max(r.sheet, 0))
  if (!s || r.headerRow < 1) return []
  return s.sample[r.headerRow - 1] ?? []
}

/** How many columns to offer: the widest sheet read, and at least every mapped column. */
export function columnCount(sheets: readonly SheetInfo[], r: ImportRequest): number {
  const read = r.sheet < 0 ? sheets : sheets.filter((s) => s.index === r.sheet)
  const widest = Math.max(0, ...read.map((s) => s.colCount))
  return Math.max(widest, ...r.mapping.map((m) => m.col + 1))
}
