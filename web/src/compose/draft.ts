import type { Batch, FieldEdit, ItemDto, ResolvedTemplate, SessionUser } from '../api/types'
import { canCreate, canRewrite } from '../permissions'
import { blankDoc, docOf, EMPTY_DOC, richValue, sameDoc, type RichNode } from '../richtext/value'

/** A 현업 요구사항 as the composer holds it while it is written. */
export interface Draft {
  name: string
  body: RichNode
  bizId: number | null
  dept: string
  /** YYYY-MM-DD, or '' for none. */
  date: string
  /** B's 소속: the 화면 or 업무 규칙 it is about, null for its 업무; and a component of that 화면, null for the whole. */
  ownerItem: number | null
  ownerPart: number | null
}

export type DraftKey = keyof Draft

/**
 * Each part of a draft and its cell: the batch address, the value sent (null: empty), and the template field that marks
 * it required (none for the name and 업무, core cells no template marks). Creates, edits, loading a saved one and the
 * marks of what 제출 found empty all read this table.
 */
interface Part {
  key: DraftKey
  address: string
  label: string
  field?: string
  /** Required though no template marks it: the server refuses 제출 without it (req.flow.Flow.blanks). */
  need?: true
  wire: (d: Draft) => unknown
  read: (it: ItemDto) => Draft[DraftKey]
  same?: (a: unknown, b: unknown) => boolean
}

const text = (s: string) => (s.trim() === '' ? null : s.trim())
const str = (v: unknown) => (typeof v === 'string' ? v : '')

export const PARTS: readonly Part[] = [
  { key: 'name', address: 'name', label: '요구사항 이름', wire: (d) => text(d.name), read: (it) => it.name ?? '' },
  { key: 'bizId', address: 'biz', label: '업무', need: true, wire: (d) => d.bizId, read: (it) => it.bizId },
  { key: 'dept', address: 'fields.requester_dept', label: '요청 부서', field: 'requester_dept', wire: (d) => text(d.dept),
    read: (it) => str(it.fields.requester_dept) },
  { key: 'date', address: 'fields.desired_date', label: '희망 일자', field: 'desired_date', wire: (d) => (d.date === '' ? null : d.date),
    read: (it) => str(it.fields.desired_date) },
  { key: 'body', address: 'fields.content', label: '요구 내용', field: 'content', wire: (d) => (blankDoc(d.body) ? null : richValue(d.body)),
    read: (it) => docOf(it.fields.content) ?? EMPTY_DOC,
    same: (a, b) => (a === null || b === null ? a === b : sameDoc((a as { doc: RichNode }).doc, (b as { doc: RichNode }).doc)) },
  // the 소속 before its component: an edit of both lands in this order
  { key: 'ownerItem', address: 'ownerItem', label: '소속', wire: (d) => d.ownerItem ?? null, read: (it) => it.ownerItemId ?? null },
  { key: 'ownerPart', address: 'ownerPart', label: '화면 요소', wire: (d) => d.ownerPart ?? null, read: (it) => it.ownerPartId ?? null },
]

export const TYPE = 'BIZ_REQ'
/** The status a requirement is written in; past it, 상세 shows it. */
export const DRAFT_STATUS = '작성중'

export function emptyDraft(bizId: number | null): Draft {
  return { name: '', body: EMPTY_DOC, bizId, dept: '', date: '', ownerItem: null, ownerPart: null }
}

export function draftOf(it: ItemDto): Draft {
  const d = emptyDraft(null)
  for (const p of PARTS) (d as unknown as Record<string, unknown>)[p.key] = p.read(it)
  return d
}

const sameWire = (p: Part, a: Draft, b: Draft) => {
  const x = p.wire(a)
  const y = p.wire(b)
  return p.same ? p.same(x, y) : x === y
}

/** What differs from what the server holds, part by part. */
export function changed(now: Draft, saved: Draft): DraftKey[] {
  return PARTS.filter((p) => !sameWire(p, now, saved)).map((p) => p.key)
}

/** The create of a new draft, its empty parts left out. */
export function createBatch(d: Draft): Batch {
  const values: Record<string, unknown> = {}
  for (const p of PARTS) {
    const v = p.wire(d)
    if (v !== null) values[p.address] = v
  }
  return { creates: [{ type: TYPE, values }] }
}

/** The edits that bring the saved requirement to the draft. */
export function editsOf(itemId: number, now: Draft, saved: Draft): FieldEdit[] {
  return PARTS.filter((p) => !sameWire(p, now, saved)).map((p) => ({ itemId, field: p.address, value: p.wire(now) }))
}

/** The part a batch address belongs to. */
export const partAt = (address: string | null) => PARTS.find((p) => p.address === address)

/** Whether the template shows the part (a 업무 can hide a field); the name and 업무 always show. */
export function shows(key: DraftKey, template: ResolvedTemplate | null): boolean {
  const p = PARTS.find((x) => x.key === key)!
  return !p.field || !template || template.fields.some((f) => f.key === p.field)
}

/** 칸 설명 of the part's template field: what to write there; empty when the field has none. */
export function helpOf(key: DraftKey, template: ResolvedTemplate | null): string {
  const p = PARTS.find((x) => x.key === key)!
  return (p.field && template?.fields.find((f) => f.key === p.field)?.help) || ''
}

export function required(key: DraftKey, template: ResolvedTemplate | null): boolean {
  const p = PARTS.find((x) => x.key === key)!
  return !!p.need || (!!p.field && !!template?.fields.find((f) => f.key === p.field)?.required)
}

/** What the similar list is asked with: the name and the body's text, cut where the server stops reading. */
export function similarQuery(d: Draft): { name: string; text: string } {
  return { name: d.name.trim().slice(0, 200), text: richValue(d.body).text.trim().slice(0, 500) }
}

/** May write a new 현업 요구사항: where the home and the list offer 요구사항 쓰기. */
export const canWrite = (u: SessionUser | null | undefined) => !!u && canCreate(u, TYPE, null)

/** May go on writing this one in the composer: a 현업 요구사항 at 작성중 whose text the user may change. */
export const canResume = (u: SessionUser | null | undefined, it: ItemDto) =>
  !!u && it.type === TYPE && it.status === DRAFT_STATUS && canRewrite(u, it.type, it.bizId, it.createdBy, it.ownerIds ?? [])
