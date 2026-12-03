import type { Element as DrawingElement } from '../drawing/model'
import type { RichNode } from '../richtext/value'
import type { BaselineView } from '../baseline/api'

export type Role = 'ADMIN' | 'PM' | 'BA' | 'DEV' | 'BUSINESS' | 'VIEWER'

/** `staff`: a role with a power beyond ADD_BIZ (req.auth.Role#staff); only STAFF_ACCOUNTS gives or takes one. */
export const ROLES: { value: Role; label: string; staff?: true }[] = [
  { value: 'ADMIN', label: '관리자', staff: true },
  { value: 'PM', label: 'PM', staff: true },
  { value: 'BA', label: 'BA' },
  { value: 'DEV', label: '개발자' },
  { value: 'BUSINESS', label: '현업' },
  { value: 'VIEWER', label: '조회' },
]

/** A power outside the items (req.auth.Capability); the server's table gives each role its own. */
export type Capability = 'USAGE' | 'FEEDBACK' | 'TAKE_BASELINE' | 'DELETE_BASELINE' | 'ADD_BIZ' | 'REGISTER_TEAM' | 'STAFF_ACCOUNTS'
  | 'PROJECT_SETTINGS'

/** The signed-in user (GET /api/auth/me). */
export interface SessionUser {
  id: number
  login: string
  displayName: string
  /** 부서, shown on 내 계정. */
  department?: string
  role: Role
  roleLabel: string
  bizIds: number[]
  mustChangePassword: boolean
  capabilities: Capability[]
  /** The screens the user gets, A or B (ab/variant.ts); absent from an older server. */
  uiVariant?: 'A' | 'B'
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
  /** The screens the user gets, A or B (관리자 sets it). */
  uiVariant?: 'A' | 'B'
}

export type CreatedUser = AdminUser & { tempPassword: string }

/** A 회원 가입 request waiting in 사용자 관리 (GET /api/admin/signups); `role` is the role asked for. */
export interface SignupRequest {
  id: number
  login: string
  displayName: string
  department: string
  role: Role
  roleLabel: string
  createdAt: string
}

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
  /** The first 담당자 (ownerIds[0]), for what still names one. */
  ownerId: number | null
  /** Every 담당자, in the order they were named. */
  ownerIds: number[]
  status: string | null
  parentId: number | null
  sortKey: string
  fields: Record<string, unknown>
  version: number
  /** Who created the item: a 현업 edits the 현업 요구사항 they wrote (permissions.ts). */
  createdBy: number
  updatedBy: number
  updatedAt: string
  /** 소속 of a 요청 or 명세: the 화면 or 업무 규칙 it is written under; absent when none. */
  ownerItemId?: number | null
  /** A 명세's number under its 소속 (its alias is the 소속's code and this, two digits). */
  ownerSeq?: number | null
  /** The 화면 IO 항목 of a 화면 소속 it is pinned to. */
  ownerPartId?: number | null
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

/** One typed link (req.link.LinkView), its ends by id: their labels come beside it, each item once (`ends`). */
export interface LinkView {
  id: number
  type: string
  fromId: number
  toId: number
  attrs: Record<string, unknown>
}

/** Links and the label of every item at their ends, each once (req.link.LinkSet): GET /api/items/{id}/links. */
export interface LinkSet {
  links: LinkView[]
  ends: ItemLabel[]
}

/** One link cell as typed or pasted (req.link.LinkCells): its codes are the item's whole set of the column's links. */
export interface LinkCellEdit {
  itemId: number
  /** `link:<TYPE>:out|in`, the column's key. */
  column: string
  text: string
}

/** 되돌리기 of removed links: the other ends by id, linked again, nothing removed. */
export interface LinkCellRestore {
  itemId: number
  column: string
  ids: number[]
}

/** One cell of POST /api/projects/{p}/link-cells: what it holds now, what it added and removed, or why it changed nothing. */
export interface LinkCellAnswer {
  itemId: number
  column: string
  codes: ItemLabel[]
  added: ItemLabel[]
  removed: ItemLabel[]
  error: { code: string; message: string } | null
}

/** The cells, and the links written as the socket's `links` message carries them. */
export interface LinkCellsAnswer {
  cells: LinkCellAnswer[]
  links: { added: LinkView[]; removed: number[]; ends: ItemLabel[] }
}

/**
 * GET /api/projects/{p}/items (req.item.ListPayload). `links`: those with an end in the list; `ends`: the label of every
 * item at their ends, each once. Map keys are item ids as JSON strings; `commentCounts` holds each item's open comment
 * threads by field address (`_row`: the row's own).
 */
export interface ListPayload {
  templateVersion: number
  items: ItemDto[]
  links: LinkView[]
  ends: ItemLabel[]
  commentCounts: Record<string, Record<string, number>>
  attachmentCounts: Record<string, number>
  /** Open 영향확인 flags by item id (items without any left out). */
  impactCounts: Record<string, number>
  /** 현행 분석 marks: the items AI 작성 · 검토 전, and proposals by item id then field address. */
  analysis?: { unreviewed: number[]; proposals: Record<string, Record<string, unknown>> }
}

/** One item's 현행 분석 mark in a list: AI 작성 · 검토 전, and the values a BA may apply or dismiss, by field address. */
export interface AnalysisMark {
  unreviewed: boolean
  proposals: Record<string, unknown>
}

/** One template field (req.template.FieldDef). `options.choices` for SELECT and MULTI_SELECT. */
export interface FieldDef {
  key: string
  label: string
  type: FieldType
  options: Record<string, unknown>
  required: boolean
  bizId: number | null
  /** 칸 설명: the caption under the field's input; null or absent: none. */
  help?: string | null
}

/** GET /api/projects/{p}/templates/{type}?biz= (req.template.ResolvedTemplate). */
export interface ResolvedTemplate {
  type: string
  version: number
  statuses: string[]
  fields: FieldDef[]
  /** Items of the type have a co-edited document (the 문서 tab). */
  document?: boolean
}

/** Sets one cell; `field` is an address: code, name, biz, system, origin, owner, status or fields.<key>. */
export interface FieldEdit {
  itemId: number
  field: string
  value: unknown
  /** Why a 산출물 leaves 작성완료 (its status cell only): the server posts it as the person's row comment. */
  reason?: string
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

/** Where an item sits in a diagram (req.diagram.NodeView); `hidden`: taken off it, its place kept. */
/** req.diagram.Diagram: without a name, the 업무 view of its type; its id is null while nobody has arranged it. */
export interface Diagram {
  id: number | null
  projectId: number
  type: string
  bizId: number | null
  name: string | null
  version: number
}

export interface DiagramNode {
  itemId: number
  x: number
  y: number
  hidden: boolean
  version: number
}

/** Code, name and status of a live item (GET /api/projects/{p}/items/refs, req.link.ItemRef). */
export interface ItemLabel {
  id: number
  type: string
  code: string
  name: string | null
  status?: string | null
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

/**
 * GET /api/items/{id}/spec (req.spec.DevSpec): one item's 개발 명세 in one snapshot. `sections` come in page order
 * (ABOVE, then BELOW, then USED_BY, each by item type); map keys are item ids as JSON strings, items without any left out.
 */
export interface DevSpec {
  root: SpecItem
  sections: SpecSection[]
  /** The fields of each type as the items of one 업무 show them; a child's are its parent's 업무's. */
  templates: { bizId: number | null; template: ResolvedTemplate }[]
  impact: Record<string, ImpactReason[]>
  openComments: Record<string, number>
  /** The same by where each thread is: a field's comment address, `_row` for the item, `_doc` for its document's text. */
  openThreads?: Record<string, Record<string, number>>
  /** The items a live BA 요구사항 links to: a 현행 one shows 변경. */
  reqLinked: number[]
  /**
   * The readable copy of each item's co-edited document, for the items that have one; a 화면's with the drawing it came
   * with (its elements, bottom first).
   */
  documents?: Record<string, { doc: RichNode; text: string; drawing?: DrawingElement[] }>
  /** What of the page changed since the 기준선 asked for (`?baseline=`), null when none was. */
  baseline?: ShownChanges | null
}

/**
 * req.baseline.ShownChanges: the page's live items against a 기준선. `items`: each one added, changed or 기준선 밖 since, by
 * id (the same are left out); `gone`: each shown parent's child rows the 기준선 kept that are gone now, in list order.
 */
export interface ShownChanges {
  baseline: BaselineView
  items: Record<string, ShownChange>
  gone: Record<string, ItemLabel[]>
}

/** One item against the 기준선: `cells` as BaselineDiff.changed; `before` the item then (CHANGED only); `document` changed. */
export interface ShownChange {
  mark: 'ADDED' | 'CHANGED' | 'OUTSIDE'
  cells: string[]
  before: ItemDto | null
  document: boolean
}

/** ABOVE: the requirements the root realizes and those above them. USED_BY: what uses the root, listed. BELOW: the rest, in full. */
export type SpecPart = 'ABOVE' | 'BELOW' | 'USED_BY'

export interface SpecSection {
  part: SpecPart
  type: string
  items: SpecItem[]
}

/** An item, the links that reached it (none for the root), and its live children in order (none in USED_BY). */
export interface SpecItem {
  item: ItemDto
  via: SpecVia[]
  children: ItemDto[]
}

/** `up`: the link leads from the item to the page (its reverse label); `through`: the root's child or requirement it joins. */
export interface SpecVia {
  type: string
  up: boolean
  attrs: Record<string, unknown>
  through: number | null
}

/**
 * One history row (req.item.HistoryEntry); `field` is set on UPDATE rows and on EVENT rows (`round`, `answer`, `impact`:
 * what the workflow did besides a status, which 되돌리기 never applies to).
 */
export interface HistoryEntry {
  id: number
  itemId: number
  batchId: string
  changedBy: number
  changedByName: string
  changedAt: string
  op: 'CREATE' | 'UPDATE' | 'DELETE' | 'RESTORE' | 'MOVE' | 'EVENT'
  field: string | null
  oldValue: unknown
  newValue: unknown
  /** What moved a workflow status or wrote an EVENT row: the action (`CONFIRM`) or `AUTO:<rule>`; null otherwise. */
  cause?: string | null
}

export type FlowAction =
  | 'SUBMIT' | 'WITHDRAW' | 'START_ANALYSIS' | 'REJECT' | 'RESUBMIT'
  | 'REQUEST_CONFIRM' | 'CANCEL_REQUEST' | 'CONFIRM' | 'ASK_REVISION' | 'UNCONFIRM'

/** What one item asks of the user now (req.flow.FlowView): the client shows it as it comes and holds no copy of the rules. */
export interface FlowView {
  itemId: number
  status: string | null
  /** The user's actions now, in order; `refusal`: why one cannot be taken (null: it can). */
  actions: { action: FlowAction; label: string; needsText: boolean; refusal: string | null }[]
  /** A BA 요구사항's latest confirmation round; null for a 현업 요구사항 or before the first 확인요청. */
  round: FlowRound | null
  /** The item's open 영향확인 flags, any type. */
  impact: ImpactView
  /** A 현업 요구사항: where it has got to and who has it (its 진행 줄); null for other types. */
  progress?: Progress | null
  /** A BA 요구사항 whose latest round asks the user: the live 현업 요구사항 it refines, as written. */
  origins?: FlowOrigin[]
  /** When the user may take 확인요청: whom it asks unless others are chosen. */
  ask?: { recipients: { id: number; name: string }[] } | null
  /** From round 2 on, for the one asking and the ones asked: the parts changed since round 1, by label. */
  changed?: string[]
  /** A BA 요구사항 or IT 요건: its 구현 진행; null for other types. */
  build?: Build | null
}

/** 구현 진행 (req.flow.BuildReader): `done` of the `total` live 산출물 the requirement links to are 작성완료. */
export interface Build {
  done: number
  total: number
}

export interface FlowOrigin {
  id: number
  code: string
  name: string
  /** Its 요구 내용 as stored. */
  content: unknown
}

export interface FlowRejection {
  by: { id: number; name: string }
  at: string
  reason: string
}

/**
 * Where one 현업 요구사항 has got to (req.flow.Progress): the facts its 진행 줄 is told from. `submittedAt`: its last 제출;
 * `statusAt`: when it reached its status; `analyst`: its 담당 BA, `since` when they started its 분석 (null when they are its
 * 담당 by another rule); `ba`: the live BA 요구사항 refining it, counted by status; `rejection`: at 반려, who, when, why;
 * `changedAt`: the newest change of it or of those BA 요구사항, the home's order. A time the history does not hold is null.
 */
export interface Progress {
  itemId: number
  status: string
  submittedAt: string | null
  statusAt: string | null
  analyst: { user: { id: number; name: string }; since: string | null } | null
  ba: { status: string; count: number }[]
  rejection: FlowRejection | null
  changedAt: string
}

/** Open 영향확인 flags, the newest first, and whether the user may clear them (req.impact.ImpactView). */
export interface ImpactView {
  reasons: ImpactReason[]
  canAck: boolean
}

/**
 * One flag: the item whose change raised it, who changed it when, and what its changes did ("C0 길이: 없음 → 20"), null
 * for a flag from before change summaries.
 */
export interface ImpactReason {
  source: ItemRef
  by: { id: number; name: string }
  at: string
  summary: string | null
  /** The source's type and the fields its summary names ("TABLE:fields.length"); null when it does not say. */
  kind?: string | null
  /** The viewer's open rows of that kind: 같은 내용 모두 확인 shows when there is more than one. */
  same?: SameKind | null
}

/** A user's open 영향확인 rows of one kind of change: how many changes, and how many of their items. */
export interface SameKind {
  rows: number
  items: number
}

export interface FlowRound {
  id: number
  seq: number
  requestedBy: { id: number; name: string }
  requestedAt: string
  /** Why the round opened: a 확인요청 pressed, or a change to the item while one was open. */
  reason: 'REQUEST' | 'CONTENT_CHANGED'
  reasonLabel: string
  open: boolean
  outcomeLabel: string | null
  recipients: FlowRecipient[]
  /** What the BA asked the recipients to look at; null without one. */
  note?: string | null
}

export interface FlowRecipient {
  user: { id: number; name: string }
  /** null while waiting. */
  answer: 'CONFIRMED' | 'REVISION' | null
  answerLabel: string
  answeredAt: string | null
  /** false once the user was deactivated. */
  active: boolean
  /** Why the round no longer waits for them ("비활성", or "조회 역할" once made 조회); null while it does. */
  left: string | null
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
  /** The items 요구사항 없는 신규 항목 or 산출물 없는 IT 요건 would list but for their 해당 없음, in their order. */
  notApplicable: NotApplicable[]
  /** By a row's BA 요구사항 or IT 요건 id: its 구현 진행; one with no 산출물 linked is absent. */
  builds?: Record<string, Build>
}

/**
 * 해당 없음 (req.matrix.TraceMatrixView.NotApplicable): the item is off the `gap` list it would be on (a 산출물 needs no
 * requirement, an IT 요건 no 산출물), as `by` said at `at`, for `reason`.
 */
export interface NotApplicable {
  id: number
  gap: string
  reason: string
  by: string
  at: string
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

/**
 * One (현업, BA) pair, or an IT 요건 with `biz` null; `req`: the BA 요구사항 or IT 요건; `cells` by column type, a child
 * under its parent's type; `tests`: the 단위테스트.
 */
export interface MatrixRow {
  goal: number | null
  biz: number | null
  req: number | null
  cells: Record<string, number[]>
  tests: number[]
}

export interface GapList {
  gap: string
  label: string
  ids: number[]
}

/** What a notification is about, in the order one outranks the next for a (user, item) (req.inbox.NoteKind). */
export type NoteKind = 'MENTION' | 'REPLY' | 'COMMENT' | 'CONFIRM_REQUEST' | 'CONFIRM_RESULT' | 'TEXT_MENTION' | 'ASSIGNED' | 'IMPACT' | 'STATUS'
  | 'CHANGE' | 'LINKED' | 'CONFIRM_REMINDER' | 'IMPACT_REMINDER'

/**
 * One notification of the bell (req.inbox.NotificationView). `opens`: the item, its 댓글 or 문서 tab, the bell's 영향확인 대기
 * (an IMPACT note's item is the changed source, not the user's item), the home's 내 담당 항목 (an ASSIGNED note
 * counting several items, which names only the newest), or a LINKED note's own page. `at`: the newest event it counts.
 */
export interface NotificationView {
  id: number
  kind: NoteKind
  item: ItemLabel
  summary: string
  count: number
  at: string
  read: boolean
  opens: 'item' | 'history' | 'comments' | 'document' | 'recheck' | 'my-items' | 'links'
  /** The thread of a MENTION, REPLY or COMMENT; with `opens` 'document', the one to show on the document. */
  thread: number | null
  /** What a CHANGE or IMPACT note's change did, as 내 할 일, the banner and the 개발 명세 say it; null when it does not say. */
  changes: string | null
}

/**
 * GET /api/notifications/{id}/links (req.inbox.LinkedNote): what a LINKED note holds, by the item each link landed on, in
 * the order they came; its first 50 lines, `more` the rest. A line's `other` is null when that item is gone.
 */
export interface LinkedNote {
  id: number
  summary: string
  at: string
  read: boolean
  groups: { item: ItemLabel; lines: { what: string; code: string; other: ItemLabel | null }[] }[]
  more: number
}

/** GET /api/projects/{p}/notifications: newest first, 50 a page; `next` is the next page's `before`, null on the last. */
export interface InboxPage {
  items: NotificationView[]
  next: string | null
  unread: number
}

export interface TodoPerson {
  id: number
  name: string
}

/** GET /api/projects/{p}/todo (req.inbox.Todo): computed from the rounds and flags as they are now. */
export interface Todo {
  /** 확인 대기: open rounds waiting for the user's answer, newest request first. */
  confirm: { item: ItemLabel; requestedBy: TodoPerson; requestedAt: string }[]
  /** 영향확인 대기: the user's flagged items by source, the newest flag first; `items` at most 50 of `count`. */
  recheck: {
    source: ItemLabel; by: TodoPerson; at: string; count: number; items: ItemLabel[]; summary: string | null
    kind?: string | null; same?: SameKind | null
  }[]
}
