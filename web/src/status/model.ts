import { listLink, type BizScope } from '../grid/listLink'
import type { Place, StatusView } from './api'

/** What the 현황 and the 주간 보고 read from the address: `?biz=3&biz=5&system=2&weeks=8`, `?week=2026-11-16`. */
export interface StatusFilter {
  /** The chosen 업무; none: every 업무. */
  biz: number[]
  system: number | null
  weeks: number
}

export const WEEK_CHOICES = [4, 8, 12, 26]
const DEFAULT_WEEKS = 8

const id = (s: string | null): number | null => (s !== null && /^\d+$/.test(s) ? Number(s) : null)

export function readStatusFilter(params: URLSearchParams): StatusFilter {
  const weeks = id(params.get('weeks'))
  return {
    biz: [...new Set(params.getAll('biz').flatMap((b) => id(b) ?? []))],
    system: id(params.get('system')),
    weeks: weeks !== null && WEEK_CHOICES.includes(weeks) ? weeks : DEFAULT_WEEKS,
  }
}

/** The address with the filter changed; the rest of it kept. */
export function writeStatusFilter(params: URLSearchParams, change: Partial<StatusFilter>): URLSearchParams {
  const next = new URLSearchParams(params)
  if (change.biz !== undefined) {
    next.delete('biz')
    change.biz.forEach((b) => next.append('biz', String(b)))
  }
  if (change.system !== undefined) {
    if (change.system === null) next.delete('system')
    else next.set('system', String(change.system))
  }
  if (change.weeks !== undefined) {
    if (change.weeks === DEFAULT_WEEKS) next.delete('weeks')
    else next.set('weeks', String(change.weeks))
  }
  return next
}

/** A 업무 toggled in or out of the choice, kept in the menu's order. */
export function toggleBiz(chosen: number[], bizId: number, order: number[]): number[] {
  const next = new Set(chosen)
  if (next.has(bizId)) next.delete(bizId)
  else next.add(bizId)
  return order.filter((b) => next.has(b))
}

/** A 현황 row: one 업무, or 합계 over what the filter chose. */
export type Row = Place | 'total'

/** The 업무 a row's numbers count, as a list's address names them: 합계 is the chosen ones, or every one. */
export function rowBiz(row: Row, filter: StatusFilter): BizScope {
  if (row !== 'total') return [row.id]
  return filter.biz.length ? filter.biz : 'all'
}

/** The list a status count counts, 내 것만 off. */
export function statusLink(type: string, status: string, row: Row, filter: StatusFilter): string {
  return listLink(type, { status, biz: rowBiz(row, filter), system: filter.system })
}

/** The list a 누락 점검 count counts: the gap's items of the type in the row's 업무 and the chosen 현행 시스템. */
export function gapLink(type: string, gap: string, row: Row, filter: StatusFilter): string {
  return listLink(type, { gap, biz: rowBiz(row, filter), system: filter.system })
}

/** The 주간 보고 of the week from `monday`, for the chosen 업무. */
export function weeklyLink(monday: string | null, biz: number[]): string {
  const p = new URLSearchParams()
  if (monday) p.set('week', monday)
  biz.forEach((b) => p.append('biz', String(b)))
  const s = p.toString()
  return `/status/weekly${s ? `?${s}` : ''}`
}

const inRow = (row: Row) => (b: number | null) => row === 'total' || b === row.id

/** The row's counts of the type by status. */
export function statusCounts(view: StatusView, type: string, row: Row): Map<string, number> {
  const out = new Map<string, number>()
  const here = inRow(row)
  for (const s of view.statuses) if (s.type === type && here(s.bizId)) out.set(s.status, (out.get(s.status) ?? 0) + s.count)
  return out
}

/** The statuses to show, in the workflow's order, then any other the counts hold. */
export function statusColumns(view: StatusView, type: string, workflow: string[]): string[] {
  const extra = new Set(view.statuses.filter((s) => s.type === type && !workflow.includes(s.status)).map((s) => s.status))
  return [...workflow, ...[...extra].sort()]
}

/**
 * 확인율 of BA 요구사항: 확인완료 over every one that has left 작성중 (확인요청, 확인완료, 보완요청 and any later);
 * null when none has.
 */
export function confirmRate(byStatus: Map<string, number>): number | null {
  let past = 0
  for (const [status, n] of byStatus) if (status !== '작성중') past += n
  return past === 0 ? null : (byStatus.get('확인완료') ?? 0) / past
}

/** The row's counts of the gap by type, in the order the types come in the counts. */
export function gapCounts(view: StatusView, gap: string, row: Row): [string, number][] {
  const out = new Map<string, number>()
  const here = inRow(row)
  for (const g of view.gaps) if (g.gap === gap && here(g.bizId)) out.set(g.type, (out.get(g.type) ?? 0) + g.count)
  return [...out]
}

const day = (iso: string) => new Date(`${iso}T00:00:00Z`)
const iso = (d: Date) => d.toISOString().slice(0, 10)

/** The Monday `weeks` weeks from the one given (a yyyy-MM-dd). */
export function shiftWeek(monday: string, weeks: number): string {
  const d = day(monday)
  d.setUTCDate(d.getUTCDate() + weeks * 7)
  return iso(d)
}

/** The Monday of the week a yyyy-MM-dd day is in. */
export function mondayOf(date: string): string {
  const d = day(date)
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7))
  return iso(d)
}

/** `11/16` */
export const shortDay = (date: string) => `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`

export const number = (n: number) => n.toLocaleString('ko-KR')

export const percent = (r: number | null) => (r === null ? '–' : `${Math.round(r * 100)}%`)
