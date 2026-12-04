import { ROLES, type Capability, type ItemDto, type Role, type SessionUser } from './api/types'

/*
 * What the user may do to items, as the server decides it (req.project.Permissions, kept row for row in step by
 * permissions.test.ts). The grid shows refused cells read-only and leaves them out of paste and fill, and offers 행 추가
 * only where a row could be added. Presentation only: the server checks every cell again.
 */

/** A power outside the items, as /api/auth/me lists the user's (req.auth.Role's table). */
export function can(user: SessionUser | null | undefined, c: Capability): boolean {
  return !!user?.capabilities.includes(c)
}

/** The roles the user may give or take: the staff ones (관리자, PM) only with STAFF_ACCOUNTS. */
export function rolesFor(user: SessionUser | null | undefined): typeof ROLES {
  return can(user, 'STAFF_ACCOUNTS') ? ROLES : ROLES.filter((r) => !r.staff)
}

/** May work on an account of this role (its role, 사용, 임시 비밀번호, 업무). */
export function canManageAccount(user: SessionUser | null | undefined, role: Role): boolean {
  return can(user, 'REGISTER_TEAM') && (can(user, 'STAFF_ACCOUNTS') || !ROLES.find((r) => r.value === role)?.staff)
}

/** May rename the 업무 (req.project.ProjectController): any by REGISTER_TEAM, else one the user is assigned to (a BA's own). */
export function canRenameBiz(user: SessionUser | null | undefined, bizId: number): boolean {
  return can(user, 'REGISTER_TEAM') || (can(user, 'ADD_BIZ') && !!user?.bizIds.includes(bizId))
}

/**
 * May add an 업무 under this one (null: at the top), as 프로젝트 관리's 업무 추가 (ProjectController.createBiz): ADD_BIZ, and
 * under an 업무 only by REGISTER_TEAM or one who holds it.
 */
export function canAddBiz(user: SessionUser | null | undefined, parentId: number | null): boolean {
  return can(user, 'ADD_BIZ') && (parentId === null || can(user, 'REGISTER_TEAM') || !!user?.bizIds.includes(parentId))
}

/** May move this 업무 under that one (null: the top): REGISTER_TEAM anywhere, else within the 업무 the user holds. */
export function canMoveBiz(user: SessionUser | null | undefined, id: number, parentId: number | null): boolean {
  if (can(user, 'REGISTER_TEAM')) return true
  return can(user, 'ADD_BIZ') && !!user?.bizIds.includes(id) && parentId !== null && user.bizIds.includes(parentId)
}

/** The cells that place and track an item: a BA changes only these on a 현업 요구사항 someone else wrote (Permissions.TRIAGE). */
export const TRIAGE: ReadonlySet<string> = new Set(['biz', 'system', 'status', 'owner', 'ownerItem', 'ownerPart'])

const REQUIREMENTS: readonly string[] = ['GOAL', 'BIZ_REQ', 'BA_REQ']

/** What a 현업 writes in the 업무 they are assigned to (Permissions.BUSINESS_WRITES): 요청, 명세, 화면 and 업무 규칙. */
const BUSINESS_WRITES: readonly string[] = ['BIZ_REQ', 'BA_REQ', 'SCREEN', 'SCREEN_IO', 'RULE']

/** The types whose text only their writer and their 담당자 change (Permissions.OWNED_TEXT): 요청 and 명세. */
const OWNED_TEXT: readonly string[] = ['BIZ_REQ', 'BA_REQ']

/** The item as a whole (Permissions.canEdit): its triage cells, its links, resolving its comments. */
export function canEdit(user: SessionUser, type: string, bizId: number | null, createdBy: number): boolean {
  switch (user.role) {
    case 'ADMIN':
      return true
    case 'VIEWER':
    case 'PM':
      return false
    case 'BUSINESS':
      if (type === 'BIZ_REQ' && createdBy === user.id) return true
      if (!BUSINESS_WRITES.includes(type)) return false
      break
    case 'BA':
      if (type === 'GOAL') return true
      break
    case 'DEV':
      if (REQUIREMENTS.includes(type)) return false
  }
  return bizId !== null && user.bizIds.includes(bizId)
}

/**
 * What the item says (Permissions.canRewrite): every cell but the triage ones, its files, deleting it. A 요청 or 명세 only
 * its writer and its 담당자 change; others comment.
 */
export function canRewrite(user: SessionUser, type: string, bizId: number | null, createdBy: number, ownerIds: readonly number[]): boolean {
  if (user.role === 'ADMIN') return true
  if (!OWNED_TEXT.includes(type)) return canEdit(user, type, bizId, createdBy)
  return writesType(user, type) && (createdBy === user.id || ownerIds.includes(user.id))
}

function writesType(user: SessionUser, type: string): boolean {
  switch (user.role) {
    case 'VIEWER':
    case 'PM':
      return false
    case 'BUSINESS':
      return BUSINESS_WRITES.includes(type)
    case 'DEV':
      return !REQUIREMENTS.includes(type)
    default:
      return true
  }
}

/**
 * Adding an item of the type in the 업무 (Permissions.canCreate). Null: none named, and the server gives the create the
 * user's first 업무 (RFP 요구사항 takes none).
 */
export function canCreate(user: SessionUser, type: string, bizId: number | null): boolean {
  if (user.role === 'BUSINESS' && type === 'BIZ_REQ') return true
  const biz = bizId ?? (type === 'GOAL' ? null : user.bizIds[0] ?? null)
  return canEdit(user, type, biz, -1)
}

/**
 * One cell of a row (Permissions.canEditCell). A row this client is still creating (a temp id, below 0) is the user's
 * own, in the 업무 the server will give it. `signOff`: the type's sign-off status, which closes the row's cells but its
 * status to all but those who sign off ({@link closedBySignOff}).
 */
export function canEditCell(user: SessionUser, item: ItemDto, field: string, signOff?: string | null): boolean {
  if (item.id < 0) return canCreate(user, item.type, item.bizId)
  if (field !== 'status' && closedBySignOff(user, item, signOff)) return false
  return TRIAGE.has(field)
    ? canEdit(user, item.type, item.bizId, item.createdBy)
    : canRewrite(user, item.type, item.bizId, item.createdBy, item.ownerIds ?? [])
}

/** Why a 확정 IT 요건 is closed (Permissions.SIGNED_OFF). */
export const SIGNED_OFF = '확정된 IT 요건은 그 업무의 BA나 관리자만 고칩니다.'

/**
 * The item stands at its type's sign-off status (IT 요건's 확정) and the user is neither ADMIN nor a BA of its 업무
 * (Permissions.canChangeSignedOff): its cells but the status, its files and deleting it are closed to them.
 */
export function closedBySignOff(user: SessionUser, item: ItemDto, signOff: string | null | undefined): boolean {
  return !!signOff && item.id >= 0 && item.status === signOff && !signsOff(user, item.bizId)
}

function signsOff(user: SessionUser, bizId: number | null): boolean {
  return user.role === 'ADMIN' || (user.role === 'BA' && bizId !== null && user.bizIds.includes(bizId))
}

/** Why a move into or out of a sign-off status is refused (Permissions.SIGN_OFF). */
export const SIGN_OFF = '확정은 그 업무의 BA나 관리자가 정합니다.'

/**
 * A status move from `from` to `to` (Permissions.canMoveStatus), on top of the right to edit the item: into or out of
 * the type's sign-off status (IT 요건's 확정) only ADMIN or a BA of the item's 업무.
 */
export function canMoveStatus(user: SessionUser, signOff: string | null | undefined, bizId: number | null, from: unknown, to: unknown): boolean {
  if (!signOff || (from !== signOff && to !== signOff)) return true
  return signsOff(user, bizId)
}

/**
 * 해당 없음 of an item and its undo (Permissions.canSetAside), by the item's 업무 (a child's, its parent's): ADMIN, or a BA
 * assigned to it.
 */
export function canSetAside(user: SessionUser, bizId: number | null): boolean {
  return user.role === 'ADMIN' || (user.role === 'BA' && bizId !== null && user.bizIds.includes(bizId))
}

/** What a grid lets the user do on one list. */
export interface ListRights {
  /** May change this cell of the row, and set it to `value` when one is given (a status, by canMoveStatus). */
  cell(item: ItemDto, field: string, value?: unknown): boolean
  /** May add a row of the list's type in the 업무 (null: none named). */
  create(bizId: number | null): boolean
  /** May send the row to the 휴지통 (canRewrite; a row still being created is the user's own). */
  remove(item: ItemDto): boolean
  /** May bring a deleted row back (canEdit). */
  restore(item: ItemDto): boolean
  /** Why the row's cells are closed to the user as a whole (a 확정 IT 요건), or null. */
  why?(item: ItemDto): string | null
}

/**
 * A list's link cell (`link:...`), as the 연결 탭 offers its links: to one who may edit the item, once it is saved. The
 * server takes a link from one who may edit either end, and refuses a 현업 the removal of a link someone else made.
 */
function canEditLinkCell(user: SessionUser, item: ItemDto): boolean {
  return item.id >= 0 && canEdit(user, item.type, item.bizId, item.createdBy)
}

/** `signOff`: the type's sign-off status (ItemTypeMeta.signOff). */
export function listRights(user: SessionUser, type: string, signOff?: string | null): Required<ListRights> {
  const moves = (item: ItemDto, field: string, value: unknown) =>
    field !== 'status' || canMoveStatus(user, signOff, item.bizId, item.id < 0 ? null : item.status, value === undefined ? null : value)
  return {
    cell: (item, field, value) =>
      (field.startsWith('link:') ? canEditLinkCell(user, item) : canEditCell(user, item, field, signOff)) && moves(item, field, value),
    create: (bizId) => canCreate(user, type, bizId),
    remove: (item) => item.id < 0 ? canCreate(user, item.type, item.bizId)
      : canRewrite(user, item.type, item.bizId, item.createdBy, item.ownerIds ?? []) && !closedBySignOff(user, item, signOff),
    restore: (item) => canEdit(user, item.type, item.bizId, item.createdBy),
    why: (item) => closedBySignOff(user, item, signOff) ? SIGNED_OFF : null,
  }
}

/** A 기획서 (PPT) or its next version in a 업무 (Permissions.canUploadDeck): ADMIN, or a BA or 현업 assigned to that 업무. */
export function canUploadDeck(user: SessionUser, bizId: number | null): boolean {
  if (user.role === 'ADMIN') return true
  return (user.role === 'BA' || user.role === 'BUSINESS') && bizId != null && user.bizIds.includes(bizId)
}
