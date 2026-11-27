import type { ItemDto, ItemLabel, LinkView, ResolvedTemplate } from '../api/types'
import { seoulText } from '../time'

/** One 기준선 (req.baseline.BaselineView). `stage`: the 단계 it stands for. */
export interface BaselineView {
  id: number
  name: string
  stage: { id: number; name: string }
  createdBy: { id: number; name: string }
  createdAt: string
  itemCount: number
  linkCount: number
  documentCount: number
}

/** A baseline as a picker offers it: its name, 단계 and when it was taken. */
export const baselineOption = (b: BaselineView) => `${b.name} · ${b.stage.name} · ${seoulText(b.createdAt)}`

/** One 단계 a 기준선 may stand for (req.baseline.BaselineStage): the project's list, in order, and how many stand for it. */
export interface BaselineStage {
  id: number
  name: string
  position: number
  baselines: number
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

/** req.doc.BlockDiff.Kind: what one block of a document is. */
export type BlockKind = 'PARAGRAPH' | 'HEADING' | 'LIST_ITEM' | 'TABLE_ROW' | 'CODE' | 'IMAGE' | 'IO' | 'DRAWING' | 'RULE'

/** One block of a document as compared: a table row's cells joined by " | ", a heading's level (else 0). */
export interface DocBlock {
  kind: BlockKind
  level: number
  text: string
}

/** One edit between two documents (req.doc.BlockDiff.Edit): `before` null when added, `after` null when removed. */
export interface BlockEdit {
  change: 'ADDED' | 'REMOVED' | 'CHANGED'
  before: DocBlock | null
  after: DocBlock | null
}

/** An item's document against a baseline (req.baseline.DocumentDiff): whether each side has one, its edits, its drawing. */
export interface DocumentDiff {
  before: boolean
  after: boolean
  blocks: BlockEdit[]
  drawingChanged: boolean
}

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
  /** Null when neither side has a document. */
  document: DocumentDiff | null
  /** The child type's frozen template, which draws `children`; null for a type without children. */
  childTemplate: ResolvedTemplate | null
  /** Its child rows added, removed or changed since, in list order. */
  children: ChildChange[]
  /** The links it gained or lost since, in link id order. */
  links: LinkChange[]
}

/** req.baseline.ListChanges.Mark: a row of a list compared with another point. */
export type ChangeMark = 'ADDED' | 'REMOVED' | 'CHANGED'

/** A child row between the two points (req.baseline.BaselineDiff.ChildChange): `cells` as BaselineDiff.changed. */
export interface ChildChange {
  id: number
  change: ChangeMark
  before: ItemDto | null
  after: ItemDto | null
  cells: string[]
}

/** A link one point holds and the other not (req.baseline.BaselineDiff.LinkChange): `other` as that point names it. */
export interface LinkChange {
  id: number
  change: ChangeMark
  type: string
  /** The item is the link's from end. */
  outgoing: boolean
  other: ItemLabel
}

/**
 * One row that differs (req.baseline.ListChanges.RowChange): its changed cells by BaselineDiff.changed's addresses, and
 * how many of its child rows and links changed.
 */
export interface RowChange {
  id: number
  mark: ChangeMark
  cells: string[]
  document: boolean
  drawing: boolean
  children: number
  links: number
}

/**
 * GET /api/projects/{p}/baselines/changes (req.baseline.ListChanges): the two points in the order they were taken (the
 * newer null for now), the rows that differ, and the rows only the other point has, to show beside the list's own.
 */
export interface ListChanges {
  older: BaselineView
  newer: BaselineView | null
  rows: RowChange[]
  others: ItemDto[]
}

export const baselinesPath = (projectId: number) => `/api/projects/${projectId}/baselines`
export const baselineItemsPath = (projectId: number, baselineId: number, type: string) =>
  `/api/projects/${projectId}/baselines/${baselineId}/items?type=${encodeURIComponent(type)}`
export const baselineTemplatePath = (projectId: number, baselineId: number, type: string, bizId: number | null) =>
  `/api/projects/${projectId}/baselines/${baselineId}/templates/${encodeURIComponent(type)}?biz=${bizId ?? ''}`
export const baselineDiffPath = (itemId: number, baselineId: number) => `/api/items/${itemId}/baseline-diff?baseline=${baselineId}`
export const baselineStagesPath = (projectId: number) => `/api/projects/${projectId}/baseline-stages`

/** The list of `type` as of `at` against `against`, each a baseline id or null for now. */
export function baselineChangesPath(projectId: number, type: string, at: number | null, against: number | null): string {
  const q = new URLSearchParams({ type })
  if (at !== null) q.set('at', String(at))
  if (against !== null) q.set('against', String(against))
  return `/api/projects/${projectId}/baselines/changes?${q}`
}

/** The document's Yjs updates as the baseline keeps them (req.doc.YProtocol#updates). */
export const baselineDocumentPath = (projectId: number, baselineId: number, itemId: number) =>
  `/api/projects/${projectId}/baselines/${baselineId}/documents/${itemId}`
/** The baseline's rows of `type` under one parent: a 화면's IO 항목 as they were. */
export const baselineChildrenPath = (projectId: number, baselineId: number, type: string, parentId: number) =>
  `${baselineItemsPath(projectId, baselineId, type)}&parent=${parentId}`
/** The page of one item's document as a baseline keeps it. */
export const baselineDocumentPage = (baselineId: number, itemId: number) => `/baselines/${baselineId}/items/${itemId}`

/** The name ADMIN is offered for a project's first baseline: the 현행 documented before the 신원장 build starts. */
export const FIRST_BASELINE_NAME = '현행 기준선'
