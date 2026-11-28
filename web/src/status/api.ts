import { api } from '../api/http'
import type { ItemLabel, TodoPerson } from '../api/types'

/** One 업무 of a report; id null: the items with none. */
export interface Place {
  id: number | null
  name: string
}

/** One 산출물 type in one 업무: its live items, those 문서화 미완료, and those the 구분 calls 신규, 변경 and 현행. */
export interface DocCount {
  bizId: number | null
  type: string
  items: number
  undocumented: number
  added: number
  changed: number
  kept: number
}

/** One type in one 업무 a 현행 분석 wrote: its items still there, and those confirmed (검토 완료). */
export interface ReviewCount {
  bizId: number | null
  type: string
  items: number
  reviewed: number
}

/**
 * What 문서화 미완료 counts for one type (req.template.TemplateService.RequiredRule): the required fields every 업무 shows,
 * whether an empty document counts, and the 업무 that hide some of them or add their own.
 */
export interface RequiredRule {
  type: string
  fields: string[]
  document: boolean
  biz: { bizId: number; hidden: string[]; added: string[] }[]
}

/** The 현황's counts per 업무 (req.status.StatusNumbers), as the page reads them now and as a record kept them. */
export interface Numbers {
  statuses: { bizId: number | null; type: string; status: string; count: number }[]
  gaps: { gap: string; bizId: number | null; type: string; count: number }[]
  documents: DocCount[]
  /** 현행 분석 검토: per 업무 and type, the items an import wrote and those a BA confirmed. Null in a record kept before 검토율 was counted. */
  reviews: ReviewCount[] | null
  /** By list (요구사항 없는 신규 항목, 산출물 없는 IT 요건) and 업무: the items it leaves out for their 해당 없음. */
  notApplicable: { gap: string; bizId: number | null; count: number }[]
}

/**
 * The 현황 a record kept, set beside now (req.status.StatusView.Then): `label` names the point (지난주, the day, the 기준선);
 * `takenAt` null when no record was kept; `biz` the 업무 it holds, null for every one; `numbers` null when there is none
 * to show, and `missing` says why.
 */
export interface Then {
  label: string
  day: string
  baselineId: number | null
  takenAt: string | null
  biz: number[] | null
  numbers: Numbers | null
  missing: string | null
}

/** req.status.StatusView.Sentences: `required` by type; `biz` by type, then by 업무 id, for the 업무 whose rule differs. */
export interface Sentences {
  confirm: string
  done: string
  origin: string
  notApplicable: string
  review: string
  required: Record<string, string>
  biz: Record<string, Record<string, string>>
}

/**
 * 구현 진행 summed over one 업무's BA 요구사항 or IT 요건 (req.flow.BuildReader.BuildCount): `done` of `total` linked 산출물
 * are 작성완료; `items`: the requirements linked to any. Now only: no record keeps it.
 */
export interface BuildCount {
  bizId: number | null
  type: string
  done: number
  total: number
  items: number
}

/** GET /api/projects/{p}/status (req.status.StatusView): the 현황 read at `at`, `trend` this week last. */
export interface StatusView extends Numbers {
  at: string
  biz: Place[]
  reviews: ReviewCount[]
  builds?: BuildCount[]
  /** Each 누락 점검 list's label, in the 추적표's tab order. */
  gapLabels: Record<string, string>
  /** What each 누락 점검 list counts, in words. */
  gapRules: Record<string, string>
  rules: RequiredRule[]
  /** How the numbers are counted, in the server's words (req.status.StatusRules); the page has no copy of its own. */
  sentences: Sentences
  trend: { monday: string; created: number; submitted: number; confirmed: number }[]
  /** The day the nightly record of these numbers began; null before its first night. */
  recordedSince: string | null
  /** The 비교 기준's numbers; null when none was asked. */
  then: Then | null
}

/** The kinds the 주간 보고 counts (req.status.Kind), in its column order. */
export type Kind =
  | 'CREATED_BIZ' | 'CREATED_BA' | 'SUBMITTED' | 'REJECTED' | 'CONFIRMED' | 'REVISION' | 'LINKED' | 'IMPACT_RAISED' | 'IMPACT_CLEARED'

/** `detail`: a link's other end, a cleared 영향확인's sources, a raised one's source. */
export interface Change {
  kind: Kind
  item: ItemLabel
  bizId: number | null
  deleted: boolean
  at: string
  by: TodoPerson | null
  detail: string | null
}

/** `since`: the request, or the oldest open flag's start; `note`: who still has to confirm, the sources. */
export interface Waiting {
  item: ItemLabel
  bizId: number | null
  since: string
  by: TodoPerson | null
  note: string | null
}

/**
 * GET /api/projects/{p}/status/weekly (req.status.WeeklyReport): the week from Monday `week` (Asia/Seoul) for the chosen 업무.
 * `counts` per 업무 (a link in each end's), `totals` over them (a link once), `changes` per kind and 업무 at most 100,
 * the waiting lists as they are now, and the kinds the record began too late to count for this week (`unrecorded`).
 */
export interface WeeklyReport {
  week: string
  from: string
  to: string
  at: string
  kinds: Record<Kind, string>
  biz: Place[]
  counts: { kind: Kind; bizId: number | null; count: number }[]
  totals: Record<Kind, number>
  changes: Change[]
  /** The oldest open ones only (10); the counts say how many are open. */
  confirmWaiting: Waiting[]
  impactWaiting: Waiting[]
  confirmWaitingCount: number
  impactWaitingCount: number
  unrecorded: { kind: Kind; since: string }[]
}

/** GET /api/projects/{p}/status/gaps/{gap}?type=: the ids a 현황 누락 count counts, of every 업무. */
export interface GapIds {
  at: string
  label: string
  ids: number[]
  /** 문서화 미완료 only: the keys of the required fields each 업무's items must fill (bizId null: the items with none). */
  required: { bizId: number | null; keys: string[] }[]
}

const params = (entries: [string, string | number | null | undefined][]) => {
  const p = new URLSearchParams()
  for (const [k, v] of entries) if (v !== null && v !== undefined && v !== '') p.append(k, String(v))
  const s = p.toString()
  return s ? `?${s}` : ''
}

export const statusApi = {
  /** `compare`: the 비교 기준 as the address names it (`week`, a yyyy-MM-dd, `baseline-<id>`); null for none. */
  status: (p: number, biz: number[], system: number | null, weeks: number, compare: string | null) =>
    api.get<StatusView>(`/api/projects/${p}/status${params([...biz.map((b): [string, number] => ['biz', b]), ['system', system], ['weeks', weeks],
      ['compare', compare]])}`),
  weekly: (p: number, week: string | null, biz: number[]) =>
    api.get<WeeklyReport>(`/api/projects/${p}/status/weekly${params([['week', week], ...biz.map((b): [string, number] => ['biz', b])])}`),
  weeklyExportUrl: (p: number, week: string, biz: number[]) =>
    `/api/projects/${p}/status/weekly/export${params([['week', week], ...biz.map((b): [string, number] => ['biz', b])])}`,
  statusExportUrl: (p: number, biz: number[], system: number | null, compare: string | null) =>
    `/api/projects/${p}/status/export${params([...biz.map((b): [string, number] => ['biz', b]), ['system', system], ['compare', compare]])}`,
  gapIds: (p: number, gap: string, type: string) => api.get<GapIds>(`/api/projects/${p}/status/gaps/${encodeURIComponent(gap)}${params([['type', type]])}`),
}
