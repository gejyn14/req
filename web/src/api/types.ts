export type Role = 'ADMIN' | 'BA' | 'DEV' | 'BUSINESS' | 'VIEWER'

export const ROLES: { value: Role; label: string }[] = [
  { value: 'ADMIN', label: '관리자' },
  { value: 'BA', label: 'BA' },
  { value: 'DEV', label: '설계/개발' },
  { value: 'BUSINESS', label: '현업' },
  { value: 'VIEWER', label: '조회' },
]

/** The signed-in user (GET /api/auth/me). */
export interface SessionUser {
  id: number
  login: string
  displayName: string
  role: Role
  roleLabel: string
  bizIds: number[]
  mustChangePassword: boolean
}

/** A row of the user administration list. */
export interface AdminUser {
  id: number
  login: string
  displayName: string
  department: string
  role: Role
  roleLabel: string
  active: boolean
  mustChangePassword: boolean
  locked: boolean
}

export type CreatedUser = AdminUser & { tempPassword: string }

export type FieldType = 'TEXT' | 'LONG_TEXT' | 'RICH_TEXT' | 'NUMBER' | 'DATE' | 'SELECT' | 'MULTI_SELECT' | 'USER' | 'BOOLEAN' | 'ITEM_REF'

/** One item as the server sends it (req.item.ItemDto). Template values sit in `fields` by key; empty ones are absent. */
export interface ItemDto {
  id: number
  type: string
  code: string
  name: string | null
  bizId: number | null
  systemId: number | null
  origin: string
  ownerId: number | null
  status: string | null
  parentId: number | null
  sortKey: string
  fields: Record<string, unknown>
  version: number
  /** Who created the item: a 현업 edits the 현업 요구사항 they wrote (permissions.ts). */
  createdBy: number
  updatedBy: number
  updatedAt: string
}

/** A short reference to a link end (req.link.ItemRef). */
export interface ItemRef {
  id: number
  type: string
  code: string
  name: string | null
  origin: string
  status: string | null
  bizId: number | null
}

/** One typed link (req.link.LinkView). */
export interface LinkView {
  id: number
  type: string
  from: ItemRef
  to: ItemRef
  attrs: Record<string, unknown>
}

/**
 * GET /api/projects/{p}/items (req.item.ListPayload). Map keys are item ids as JSON strings; `commentCounts` holds each
 * item's open comment threads by field address (`_row`: the row's own).
 */
export interface ListPayload {
  templateVersion: number
  items: ItemDto[]
  links: LinkView[]
  commentCounts: Record<string, Record<string, number>>
  attachmentCounts: Record<string, number>
}

/** One template field (req.template.FieldDef). `options.choices` for SELECT and MULTI_SELECT. */
export interface FieldDef {
  key: string
  label: string
  type: FieldType
  options: Record<string, unknown>
  required: boolean
  bizId: number | null
}

/** GET /api/projects/{p}/templates/{type}?biz= (req.template.ResolvedTemplate). */
export interface ResolvedTemplate {
  type: string
  version: number
  statuses: string[]
  fields: FieldDef[]
}

/** Sets one cell; `field` is an address: code, name, biz, system, origin, owner, status or fields.<key>. */
export interface FieldEdit {
  itemId: number
  field: string
  value: unknown
}

export interface NewItem {
  type: string
  parentId?: number | null
  afterId?: number | null
  values?: Record<string, unknown>
}

export interface Move {
  itemId: number
  afterId: number | null
}

/** Everything one client action changes (req.item.Batch); missing lists are empty. */
export interface Batch {
  creates?: NewItem[]
  edits?: FieldEdit[]
  deletes?: number[]
  restores?: number[]
  moves?: Move[]
}

/** One refused part of a batch (req.item.Rejection). */
export interface Rejection {
  createIndex: number | null
  itemId: number | null
  field: string | null
  code: string
  message: string
}

/** Code and name of a live item (GET /api/projects/{p}/items/refs, req.item.ItemLabel). */
export interface ItemLabel {
  id: number
  type: string
  code: string
  name: string | null
}

/** One item reached by 연결 보기 (req.link.TraceNode); `seen`: shown elsewhere in this direction, a leaf here. */
export interface TraceNode {
  item: ItemRef
  via: string
  attrs: Record<string, unknown>
  children: TraceNode[]
  seen: boolean
}

/** GET /api/items/{id}/trace (req.link.Trace). `reqLinked`: items a live BA 요구사항 links to (a 현행 one shows 변경). */
export interface Trace {
  root: ItemRef
  upstream: TraceNode[]
  downstream: TraceNode[]
  truncated: boolean
  reqLinked: number[]
}

/** One history row (req.item.HistoryEntry); `field` is set on UPDATE rows. */
export interface HistoryEntry {
  id: number
  itemId: number
  batchId: string
  changedBy: number
  changedByName: string
  changedAt: string
  op: 'CREATE' | 'UPDATE' | 'DELETE' | 'RESTORE' | 'MOVE'
  field: string | null
  oldValue: unknown
  newValue: unknown
}

/** What a batch did (req.item.BatchResult). */
export interface BatchResult {
  batchId: string
  createdIds: (number | null)[]
  rejected: Rejection[]
}

/**
 * GET /api/projects/{p}/trace-matrix (req.matrix.TraceMatrixView): the whole project's 요구사항추적표 and its gaps, built at
 * `at`. Rows and gaps name items by id; `items` (keyed by the id as a string) holds each named item and each named child's
 * parent.
 */
export interface TraceMatrixView {
  at: string
  /** The 산출물 columns, in order: a row's cells under each type. */
  columns: { type: string; label: string }[]
  items: Record<string, MatrixItem>
  rows: MatrixRow[]
  gaps: GapList[]
}

/** `origin` is the 구분 label (신규, 변경, 현행; '' for requirements); `status` is '' for a child. */
export interface MatrixItem {
  id: number
  type: string
  code: string
  name: string
  status: string
  origin: string
  bizId: number | null
  systemId: number | null
  parentId: number | null
}

/** One (현업, BA) pair; `cells` by column type, a child under its parent's type; `tests`: the 단위테스트. */
export interface MatrixRow {
  goal: number | null
  biz: number | null
  ba: number | null
  cells: Record<string, number[]>
  tests: number[]
}

export interface GapList {
  gap: string
  label: string
  ids: number[]
}
