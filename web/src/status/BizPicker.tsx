import { useBiz, type BizPick } from '../biz/BizContext'
import { BizTreePicker } from '../biz/BizTree'
import { readStatusFilter, writeStatusFilter } from './model'

/** `biz=all`: 전체 chosen over the user's own 업무, which a report with no 업무 named counts. */
const ALL = 'all'

/** The 업무 a report counts, each with those under it: those named, 전체 for `biz=all`, else the user's own (전체 with none). */
export function reportBiz(params: URLSearchParams, own: readonly number[]): number[] {
  return params.getAll('biz').length === 0 ? [...own] : readStatusFilter(params).biz
}

/** The address with the report's 업무 changed: 전체 says so only where the user has their own 업무 to fall back to. */
export function writeReportBiz(params: URLSearchParams, pick: BizPick, own: readonly number[]): URLSearchParams {
  const next = writeStatusFilter(params, { biz: pick === null ? [] : pick === 'mine' ? [...own] : [pick] })
  if (pick === null && own.length > 0) next.set('biz', ALL)
  return next
}

/** The report's 업무 as a small tree picker: one 업무 with those under it, the user's own, or 전체. */
export function BizPicker({ chosen, onChange }: { chosen: number[]; onChange: (pick: BizPick) => void }) {
  const { bizList, own } = useBiz()
  if (bizList.length === 0) return null
  const mine = own.length > 1 && chosen.length === own.length && own.every((b) => chosen.includes(b))
  const value: BizPick = chosen.length === 0 ? null : mine ? 'mine' : chosen.length === 1 ? chosen[0] : null
  const label = value === null && chosen.length > 1 ? `업무 ${chosen.length}개` : undefined
  return <BizTreePicker value={value} label={label} onChange={onChange} />
}
