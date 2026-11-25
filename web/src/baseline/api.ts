import type { ItemDto, ItemLabel, LinkView, ResolvedTemplate } from '../api/types'

/** One 기준선 (req.baseline.BaselineView). */
export interface BaselineView {
  id: number
  name: string
  createdBy: { id: number; name: string }
  createdAt: string
  itemCount: number
  linkCount: number
}

/** The names a baseline's ids stood for when it was taken, by id (JSON keys are the ids as strings). */
export interface FrozenNames {
  biz: Record<string, string>
  systems: Record<string, string>
  users: Record<string, string>
}

/** GET /api/projects/{p}/baselines/{b}/items?type= (req.baseline.BaselineList). */
export interface BaselineList {
  baseline: BaselineView
  items: ItemDto[]
  links: LinkView[]
  /** The label of every item at the links' ends, each once. */
  ends: ItemLabel[]
  /** Codes of the copied items the ITEM_REF cells and children's parents point to. */
  refs: ItemLabel[]
  names: FrozenNames
}

export type DiffState = 'SAME' | 'CHANGED' | 'ADDED_SINCE' | 'REMOVED_SINCE'

/** GET /api/items/{id}/baseline-diff?baseline= (req.baseline.BaselineDiff). `template`, `names` and `refs` draw `before`. */
export interface BaselineDiff {
  baseline: BaselineView
  state: DiffState
  before: ItemDto | null
  after: ItemDto | null
  /** Cell addresses whose values differ (a rich text by its text). */
  changed: string[]
  template: ResolvedTemplate | null
  names: FrozenNames
  refs: ItemLabel[]
}

export const baselinesPath = (projectId: number) => `/api/projects/${projectId}/baselines`
export const baselineItemsPath = (projectId: number, baselineId: number, type: string) =>
  `/api/projects/${projectId}/baselines/${baselineId}/items?type=${encodeURIComponent(type)}`
export const baselineTemplatePath = (projectId: number, baselineId: number, type: string, bizId: number | null) =>
  `/api/projects/${projectId}/baselines/${baselineId}/templates/${encodeURIComponent(type)}?biz=${bizId ?? ''}`
export const baselineDiffPath = (itemId: number, baselineId: number) => `/api/items/${itemId}/baseline-diff?baseline=${baselineId}`

/** The name ADMIN is offered for a project's first baseline: the 현행 documented before the 신원장 build starts. */
export const FIRST_BASELINE_NAME = '현행 기준선'
