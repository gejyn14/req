import { listLink, type BizScope } from '../grid/listLink'
import type { DocCount, Numbers, Place, RequiredRule, StatusView, Then } from './api'

/**
 * What the 현황 and the 주간 보고 read from the address: `?biz=3&biz=5&system=2&weeks=8&doc=SCREEN&missing=UNTESTED&compare=week`,
 * `?week=2026-11-16`.
 */
export interface StatusFilter {
  /** The chosen 업무; none: every 업무. */
  biz: number[]
  system: number | null
  weeks: number
  /** The 산출물 type the 문서화 table shows; null: the first one with items. */
  doc: string | null
  /** The 누락 점검 list the 누락 table shows; null: the first one with any. */
  missing: string | null
  /** 비교 기준: `week` (지난주), a yyyy-MM-dd, or `baseline-<id>`; null: none. */
  compare: string | null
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
    doc: params.get('doc') || null,
    missing: params.get('missing') || null,
    compare: params.get('compare') || null,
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
  for (const k of ['doc', 'missing', 'compare'] as const) {
    const v = change[k]
    if (v === undefined) continue
    if (v) next.set(k, v)
    else next.delete(k)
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
export function statusCounts(view: Numbers, type: string, row: Row): Map<string, number> {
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

/** 확인율 of BA 요구사항, as {@link CONFIRM_RULE} says; null when none has left 작성중. */
export function confirmRate(byStatus: Map<string, number>): number | null {
  const done = byStatus.get('확인완료') ?? 0
  const past = (byStatus.get('확인요청') ?? 0) + done + (byStatus.get('보완요청') ?? 0)
  return past === 0 ? null : done / past
}

/** The row's counts of the gap by type, in the order the types come in the counts. */
export function gapCounts(view: Numbers, gap: string, row: Row): [string, number][] {
  const out = new Map<string, number>()
  const here = inRow(row)
  for (const g of view.gaps) if (g.gap === gap && here(g.bizId)) out.set(g.type, (out.get(g.type) ?? 0) + g.count)
  return [...out]
}

/** How many items of the row's 업무 the list `gap` leaves out for their 해당 없음. */
export function notApplicableCount(view: Numbers, row: Row, gap: string): number {
  const here = inRow(row)
  return view.notApplicable.reduce((n, c) => (c.gap === gap && here(c.bizId) ? n + c.count : n), 0)
}

/**
 * The 추적표's 해당 없음 list, where each is shown with why, who and when. It filters on one 업무: the row's, or the only
 * one chosen; 합계 of several (and 업무 없음) open it for every 업무.
 */
export function notApplicableLink(row: Row, filter: StatusFilter, gap: string): string {
  const p = new URLSearchParams({ tab: 'gaps', gap, na: '1' })
  const biz = row !== 'total' ? row.id : filter.biz.length === 1 ? filter.biz[0] : null
  if (biz !== null) p.set('biz', String(biz))
  if (filter.system !== null) p.set('system', String(filter.system))
  return `/trace-matrix?${p}`
}

/** The list a 문서화 count counts: the type's rows in the row's 업무, all of them or those of one 구분. */
export function docLink(type: string, row: Row, filter: StatusFilter, origin?: string): string {
  return listLink(type, { biz: rowBiz(row, filter), system: filter.system, origin: origin ?? null })
}

const NO_DOCS: DocCount = { bizId: null, type: '', items: 0, undocumented: 0, added: 0, changed: 0, kept: 0 }

/** The row's 문서화 of the type; every type when `type` is null. */
export function docCounts(view: Numbers, type: string | null, row: Row): DocCount {
  const here = inRow(row)
  const out = { ...NO_DOCS, bizId: row === 'total' ? null : row.id, type: type ?? '' }
  for (const d of view.documents) {
    if ((type !== null && d.type !== type) || !here(d.bizId)) continue
    out.items += d.items
    out.undocumented += d.undocumented
    out.added += d.added
    out.changed += d.changed
    out.kept += d.kept
  }
  return out
}

/** The row's 현행 분석 items of the type (null: of every type) and those confirmed. */
export function reviewCounts(view: Numbers, type: string | null, row: Row): { items: number; reviewed: number } {
  const here = inRow(row)
  const out = { items: 0, reviewed: 0 }
  for (const r of view.reviews ?? []) {
    if ((type !== null && r.type !== type) || !here(r.bizId)) continue
    out.items += r.items
    out.reviewed += r.reviewed
  }
  return out
}

/** 검토율: the share of a 현행 분석's items a BA confirmed; null with none. */
export function reviewRate(c: { items: number; reviewed: number }): number | null {
  return c.items === 0 ? null : c.reviewed / c.items
}

/** The types a 현행 분석 wrote, in the menu's order. */
export function reviewTypes(view: StatusView, order: string[]): string[] {
  const has = new Set((view.reviews ?? []).filter((r) => r.items > 0).map((r) => r.type))
  return order.filter((t) => has.has(t))
}

export const REVIEW_RULE = '검토율 = 검토 완료 ÷ 현행 분석이 쓴 항목. 하위 항목(화면 IO 등)은 빼고 셉니다.'

/** 완료율: the share of the items with every required field filled; null with none. */
export function doneRate(c: DocCount): number | null {
  return c.items === 0 ? null : (c.items - c.undocumented) / c.items
}

/** The 산출물 types the 문서화 table offers: those with items, in the menu's order. */
export function docTypes(view: StatusView, order: string[]): string[] {
  const with_ = new Set(view.documents.filter((d) => d.items > 0).map((d) => d.type))
  return order.filter((t) => with_.has(t))
}

/** The types a 누락 점검 list counts anything of, in the menu's order. */
export function gapTypes(view: StatusView, gap: string, order: string[]): string[] {
  const with_ = new Set(view.gaps.filter((g) => g.gap === gap && g.count > 0).map((g) => g.type))
  return order.filter((t) => with_.has(t))
}

/** How many items a 누락 점검 list counts over every row. */
export function gapTotal(view: StatusView, gap: string): number {
  return view.gaps.reduce((n, g) => (g.gap === gap ? n + g.count : n), 0)
}

/** The row's count of one 누락 점검 list and type. */
export function gapCount(view: Numbers, gap: string, type: string, row: Row): number {
  const here = inRow(row)
  return view.gaps.reduce((n, g) => (g.gap === gap && g.type === type && here(g.bizId) ? n + g.count : n), 0)
}

/**
 * What the 비교 기준's record kept of the row: its numbers, or null for 기록 없음 (no record, or a 기준선 that left the
 * row's 업무 out; 합계 when any of its rows is left out); undefined when nothing is compared.
 */
export function thenOf(view: StatusView, row: Row): Numbers | null | undefined {
  const t = view.then
  if (!t) return undefined
  if (!t.numbers) return null
  const biz = t.biz
  if (biz === null) return t.numbers
  const held = (id: number | null) => id !== null && biz.includes(id)
  return (row === 'total' ? view.biz.every((b) => held(b.id)) : held(row.id)) ? t.numbers : null
}

/** 증감 of a count (+2, −1, 0) or of a rate in percentage points (+25%p); – when either side has none. */
export function delta(now: number | null, then: number | null, rate = false): string {
  if (now === null || then === null) return '–'
  const d = rate ? Math.round(now * 100) - Math.round(then * 100) : now - then
  const n = Math.abs(d).toLocaleString('ko-KR') + (rate ? '%p' : '')
  return d > 0 ? `+${n}` : d < 0 ? `−${n}` : n
}

/** The line over the tables that says what the numbers are set beside, or why nothing is. */
export function compareText(then: Then): string {
  if (!then.numbers) return `비교 기준: ${then.label}. ${then.missing ?? ''}`.trim()
  const point = then.label === then.day ? `${then.day} 기록` : `${then.label} (${then.day} 기록)`
  return `비교 기준: ${point}. 숫자 아래 줄은 그때 숫자와 증감입니다. 그때와 지금이 모두 0이면 비워 둡니다.`
}

/** The yyyy-MM-dd in Seoul `days` days from now. */
export function seoulDate(days = 0, now = Date.now()): string {
  return new Date(now + 9 * 3600_000 + days * 86400_000).toISOString().slice(0, 10)
}

/** The rule of 문서화 미완료 for one type, as a sentence. */
export function requiredText(rule: RequiredRule | undefined): string {
  const fields = rule?.fields ?? []
  if (rule?.document && fields.length) return `필수 칸(${fields.join(', ')}) 중 하나가 비었거나 문서가 빈 항목이 미완료입니다.`
  if (rule?.document) return '문서가 빈 항목이 미완료입니다.'
  if (fields.length) return `필수 칸(${fields.join(', ')}) 중 하나라도 빈 항목이 미완료입니다.`
  return '필수 칸이 없어 모두 완료로 셉니다.'
}

/** What one 업무's template does to the rule: the required fields it does not use, and those it adds; '' for none. */
export function bizRuleText(name: string, b: RequiredRule['biz'][number]): string {
  const parts: string[] = []
  if (b.hidden.length) parts.push(`${b.hidden.join(', ')} 칸을 쓰지 않아 세지 않습니다`)
  if (b.added.length) parts.push(`${b.added.join(', ')} 칸도 채워야 합니다`)
  return parts.length ? `${name}에서는 ${parts.join('. ')}.` : ''
}

export const CONFIRM_RULE = '확인율 = 확인완료 ÷ (확인요청 + 확인완료 + 보완요청). 작성중은 빼고 셉니다.'
export const DONE_RULE = '완료율 = (전체 − 미완료) ÷ 전체.'
export const ORIGIN_RULE = '구분: 신규는 새로 만드는 것, 변경은 BA 요구사항이나 IT 요건과 이어진 현행 항목, 현행은 이어지지 않은 현행 항목입니다.'
export const NOT_APPLICABLE_RULE = '해당 없음: 사유와 함께 정해 누락에서 뺀 항목입니다. 요구사항이 필요 없는 신규 항목과 산출물이 필요 없는 IT 요건입니다. 합계에 넣지 않고 따로 셉니다.'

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

/** A name as a file name takes it. */
export const fileSafe = (s: string) => s.replace(/[\\/:*?"<>|]/g, '').trim() || 'export'

/** `20261127`, the day of an instant in Seoul. */
export const seoulDay = (at: string) => new Date(new Date(at).getTime() + 9 * 3600_000).toISOString().slice(0, 10).replaceAll('-', '')

export const percent = (r: number | null) => (r === null ? '–' : `${Math.round(r * 100)}%`)
