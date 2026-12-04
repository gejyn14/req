import { describe, expect, it } from 'vitest'
import type { ItemDto, Role, SessionUser } from './api/types'
import { canCreate, canEdit, canEditCell, canMoveStatus, canRenameBiz, canRewrite, canSetAside, listRights, SIGNED_OFF } from './permissions'

const ME = 7
const BIZ = 100

const user = (role: Role, assigned = true): SessionUser =>
  ({ id: ME, login: 'u', displayName: '사용자', role, roleLabel: role, bizIds: assigned ? [BIZ] : [], mustChangePassword: false, capabilities: [] })

const item = (type: string, mine: boolean, over: Partial<ItemDto> = {}): ItemDto => ({
  id: 1, type, code: 'C1', name: null, bizId: BIZ, systemId: null, origin: 'CURRENT', ownerId: null, ownerIds: [], status: null, parentId: null,
  sortKey: 'a', fields: {}, version: 1, createdBy: mine ? ME : 999, updatedBy: 1, updatedAt: '', ...over,
})

describe('canRenameBiz (ProjectController.patchBiz)', () => {
  const as = (role: Role, capabilities: SessionUser['capabilities']) => ({ ...user(role), capabilities })
  it('any 업무 to a REGISTER_TEAM holder, only an assigned one to a BA, none to the rest', () => {
    expect(canRenameBiz(as('PM', ['ADD_BIZ', 'REGISTER_TEAM']), 999)).toBe(true)
    expect(canRenameBiz(as('BA', ['ADD_BIZ']), BIZ)).toBe(true)
    expect(canRenameBiz(as('BA', ['ADD_BIZ']), 999)).toBe(false)
    expect(canRenameBiz(as('DEV', []), BIZ)).toBe(false)
    expect(canRenameBiz(null, BIZ)).toBe(false)
  })
})

// The rows of req.project.PermissionsTest: the two sides must agree.
describe('canEdit (Permissions.canEdit)', () => {
  it.each([
    ['ADMIN', 'SCREEN', false, false, true],
    ['ADMIN', 'GOAL', false, false, true],
    ['VIEWER', 'SCREEN', true, true, false],
    ['VIEWER', 'BIZ_REQ', true, true, false],
    ['PM', 'SCREEN', true, true, false],
    ['PM', 'BIZ_REQ', true, true, false],
    ['PM', 'GOAL', true, true, false],
    ['BUSINESS', 'BIZ_REQ', false, true, true],
    ['BUSINESS', 'BIZ_REQ', true, false, true],
    ['BUSINESS', 'BIZ_REQ', false, false, false],
    ['BUSINESS', 'BA_REQ', true, false, true],
    ['BUSINESS', 'SCREEN', true, false, true],
    ['BUSINESS', 'RULE', true, false, true],
    ['BUSINESS', 'SCREEN', false, false, false],
    ['BUSINESS', 'PROGRAM', true, false, false],
    ['BA', 'GOAL', false, false, true],
    ['BA', 'SCREEN', true, false, true],
    ['BA', 'SCREEN', false, false, false],
    ['BA', 'BA_REQ', true, false, true],
    ['BA', 'BIZ_REQ', true, false, true],
    ['BA', 'BIZ_REQ', false, false, false],
    ['DEV', 'SCREEN', true, false, true],
    ['DEV', 'SCREEN', false, false, false],
    ['DEV', 'BA_REQ', true, false, false],
    ['DEV', 'BIZ_REQ', true, false, false],
    ['DEV', 'GOAL', true, false, false],
    ['BA', 'IT_REQ', true, false, true],
    ['BA', 'IT_REQ', false, false, false],
    ['DEV', 'IT_REQ', true, false, true],
    ['DEV', 'IT_REQ', false, false, false],
    ['BUSINESS', 'IT_REQ', true, true, false],
    ['VIEWER', 'IT_REQ', true, true, false],
  ] as const)('%s %s assigned=%s mine=%s -> %s', (role, type, assigned, mine, expected) => {
    expect(canEdit(user(role, assigned), type, BIZ, mine ? ME : 999)).toBe(expected)
  })

  it('an item without 업무 is nobody’s by assignment', () => {
    expect(canEdit(user('BA'), 'SCREEN', null, 1)).toBe(false)
  })
})

describe('canSetAside (Permissions.canSetAside): 해당 없음 by the item’s 업무', () => {
  it.each([
    ['ADMIN', false, true, true],
    ['ADMIN', false, false, true],
    ['BA', true, true, true],
    ['BA', false, true, false],
    ['BA', true, false, false],
    ['DEV', true, true, false],
    ['BUSINESS', true, true, false],
    ['VIEWER', true, true, false],
  ] as const)('%s assigned=%s biz=%s -> %s', (role, assigned, hasBiz, expected) => {
    expect(canSetAside(user(role, assigned), hasBiz ? BIZ : null)).toBe(expected)
  })
})

describe('canEditCell (Permissions.canEditCell): a 요청 or 명세 is rewritten by its writer and its 담당자, triaged by the rest', () => {
  it.each([
    ['BA', 'BIZ_REQ', false, false, 'biz', true],
    ['BA', 'BIZ_REQ', false, false, 'status', true],
    ['BA', 'BIZ_REQ', false, false, 'owner', true],
    ['BA', 'BIZ_REQ', false, false, 'name', false],
    ['BA', 'BIZ_REQ', false, false, 'origin', false],
    ['BA', 'BIZ_REQ', false, false, 'fields.content', false],
    ['BA', 'BA_REQ', false, false, 'name', false],
    ['BA', 'BIZ_REQ', true, false, 'name', true],
    ['BA', 'BIZ_REQ', false, true, 'fields.content', true],
    ['BA', 'BA_REQ', false, true, 'name', true],
    ['BUSINESS', 'BA_REQ', false, true, 'name', true],
    ['BUSINESS', 'BIZ_REQ', true, false, 'name', true],
    ['BUSINESS', 'BIZ_REQ', false, false, 'status', true],
    ['BA', 'SCREEN', false, false, 'fields.menu_path', true],
    ['BUSINESS', 'SCREEN', false, false, 'name', true],
    ['ADMIN', 'BIZ_REQ', false, false, 'name', true],
    ['DEV', 'BIZ_REQ', false, true, 'name', false],
    ['DEV', 'BIZ_REQ', false, false, 'status', false],
    ['VIEWER', 'BIZ_REQ', true, true, 'status', false],
  ] as const)('%s %s mine=%s owner=%s %s -> %s', (role, type, mine, owner, field, expected) => {
    expect(canEditCell(user(role), item(type, mine, { ownerIds: owner ? [5, ME] : [5] }), field)).toBe(expected)
  })

  it('a row this client is still creating is the user’s own, in the 업무 the server will give it', () => {
    const temp = (type: string) => item(type, false, { id: -100, bizId: null, createdBy: 0 })
    expect(canEditCell(user('BUSINESS'), temp('BIZ_REQ'), 'name')).toBe(true)
    expect(canEditCell(user('BA'), temp('BIZ_REQ'), 'fields.content')).toBe(true)
    expect(canEditCell(user('BA'), temp('SCREEN'), 'name')).toBe(true)
    expect(canEditCell(user('BA', false), temp('SCREEN'), 'name')).toBe(false)
    expect(canEditCell(user('VIEWER'), temp('SCREEN'), 'name')).toBe(false)
  })
})

describe('canRewrite (Permissions.canRewrite): delete and files', () => {
  it.each([
    ['BA', 'BIZ_REQ', false, false, false],
    ['BA', 'BIZ_REQ', true, false, true],
    ['BA', 'BIZ_REQ', false, true, true],
    ['BA', 'BA_REQ', false, false, false],
    ['BA', 'BA_REQ', false, true, true],
    ['BA', 'SCREEN', false, false, true],
    ['ADMIN', 'BIZ_REQ', false, false, true],
    ['BUSINESS', 'BIZ_REQ', true, false, true],
    ['BUSINESS', 'BIZ_REQ', false, false, false],
    ['BUSINESS', 'BA_REQ', false, true, true],
    ['BUSINESS', 'PROGRAM', false, true, false],
    ['DEV', 'SCREEN', false, false, true],
    ['VIEWER', 'SCREEN', true, true, false],
  ] as const)('%s %s mine=%s owner=%s -> %s', (role, type, mine, owner, expected) => {
    expect(canRewrite(user(role), type, BIZ, mine ? ME : 999, owner ? [ME] : [])).toBe(expected)
  })
})

describe('canCreate (Permissions.canCreate)', () => {
  it.each([
    ['ADMIN', 'SCREEN', false, true],
    ['VIEWER', 'SCREEN', true, false],
    ['BUSINESS', 'BIZ_REQ', false, true],
    ['BUSINESS', 'BIZ_REQ', true, true],
    ['BUSINESS', 'SCREEN', true, true],
    ['BUSINESS', 'BA_REQ', true, true],
    ['BUSINESS', 'SCREEN', false, false],
    ['BUSINESS', 'PROGRAM', true, false],
    ['BA', 'GOAL', false, true],
    ['BA', 'SCREEN', false, false],
    ['BA', 'SCREEN', true, true],
    ['DEV', 'PROGRAM', true, true],
    ['DEV', 'PROGRAM', false, false],
    ['DEV', 'BA_REQ', true, false],
  ] as const)('%s %s assigned=%s -> %s', (role, type, assigned, expected) => {
    expect(canCreate(user(role, assigned), type, BIZ)).toBe(expected)
  })

  it('with no 업무 named, a create takes the user’s first, as the server does (none for RFP 요구사항)', () => {
    expect(canCreate(user('BA'), 'SCREEN', null)).toBe(true)
    expect(canCreate(user('BA', false), 'SCREEN', null)).toBe(false)
    expect(canCreate(user('BA', false), 'GOAL', null)).toBe(true)
    expect(canCreate(user('DEV'), 'PROGRAM', null)).toBe(true)
    expect(canCreate(user('BA'), 'SCREEN', 555)).toBe(false)
  })
})

describe('listRights', () => {
  it('answers for one list: its cells by row, and its creates by 업무', () => {
    const rights = listRights(user('BA'), 'BIZ_REQ')
    expect(rights.cell(item('BIZ_REQ', false), 'status')).toBe(true)
    expect(rights.cell(item('BIZ_REQ', false), 'name')).toBe(false)
    expect(rights.create(BIZ)).toBe(true)
    expect(rights.create(555)).toBe(false)
    expect(listRights(user('VIEWER'), 'BIZ_REQ').create(null)).toBe(false)
  })

  it('a BA deletes no 현업 요구사항 someone else wrote, yet restores one; a row still being created is the user\'s to delete', () => {
    const rights = listRights(user('BA'), 'BIZ_REQ')
    expect(rights.remove(item('BIZ_REQ', false))).toBe(false)
    expect(rights.remove(item('BIZ_REQ', true))).toBe(true)
    expect(rights.restore(item('BIZ_REQ', false))).toBe(true)
    expect(rights.remove(item('BIZ_REQ', false, { id: -100, bizId: null, createdBy: 0 }))).toBe(true)
    expect(listRights(user('VIEWER'), 'BIZ_REQ').restore(item('BIZ_REQ', true))).toBe(false)
  })
  it('a link cell is the 연결 탭’s: open to one who may edit the item, once it is saved', () => {
    const ba = listRights(user('BA'), 'BIZ_REQ')
    expect(ba.cell(item('BIZ_REQ', false), 'link:REFINES:in')).toBe(true) // a BA links a 현업 요구사항 it may not reword
    expect(ba.cell(item('BIZ_REQ', true, { id: -100 }), 'link:REFINES:in')).toBe(false)
    const biz = listRights(user('BUSINESS'), 'BIZ_REQ')
    expect(biz.cell(item('BIZ_REQ', true), 'link:REFINES:in')).toBe(true)
    expect(biz.cell(item('BIZ_REQ', false), 'link:REFINES:in')).toBe(true) // a 현업 links the 업무's 요청 too (2026-12-03)
    expect(listRights(user('BUSINESS', false), 'BIZ_REQ').cell(item('BIZ_REQ', false), 'link:REFINES:in')).toBe(false)
    expect(listRights(user('VIEWER'), 'SCREEN').cell(item('SCREEN', true), 'link:REQ_ITEM:in')).toBe(false)
  })
})

// I1: an IT 요건's 확정 (req.project.Permissions.canMoveStatus), rows of req.item.ItRequirementTest.
describe('canMoveStatus (Permissions.canMoveStatus)', () => {
  it.each([
    ['ADMIN', false, '검토중', '확정', true],
    ['BA', true, '검토중', '확정', true],
    ['BA', true, '확정', '작성중', true],
    ['BA', false, '검토중', '확정', false],
    ['DEV', true, '작성중', '검토중', true],
    ['DEV', true, '검토중', '확정', false],
    ['DEV', true, '확정', '검토중', false],
    ['DEV', true, null, '확정', false],
  ] as const)('%s assigned=%s %s -> %s: %s', (role, assigned, from, to, expected) => {
    expect(canMoveStatus(user(role, assigned), '확정', BIZ, from, to)).toBe(expected)
  })

  it('a type with no sign-off status moves freely', () => {
    expect(canMoveStatus(user('DEV'), null, BIZ, '작성중', '확정')).toBe(true)
  })

  it('a list of IT 요건 keeps a 개발자 off 확정: its cell is closed at 확정, and 확정 is a value it may not set', () => {
    const dev = listRights(user('DEV'), 'IT_REQ', '확정')
    expect(dev.cell(item('IT_REQ', false, { status: '검토중' }), 'status')).toBe(true)
    expect(dev.cell(item('IT_REQ', false, { status: '검토중' }), 'status', '작성중')).toBe(true)
    expect(dev.cell(item('IT_REQ', false, { status: '검토중' }), 'status', '확정')).toBe(false)
    expect(dev.cell(item('IT_REQ', false, { status: '확정' }), 'status')).toBe(false)
    expect(dev.cell(item('IT_REQ', false, { status: '검토중' }), 'name')).toBe(true)
    expect(dev.cell(item('IT_REQ', true, { id: -100, status: null }), 'status', '확정')).toBe(false)
    const ba = listRights(user('BA'), 'IT_REQ', '확정')
    expect(ba.cell(item('IT_REQ', false, { status: '확정' }), 'status', '작성중')).toBe(true)
    expect(ba.cell(item('IT_REQ', false, { status: '검토중' }), 'status', '확정')).toBe(true)
  })

  it('a 확정 IT 요건 is closed whole to all but ADMIN and a BA of its 업무, with why (Permissions.canChangeSignedOff)', () => {
    const signed = item('IT_REQ', true, { status: '확정' })
    const dev = listRights(user('DEV'), 'IT_REQ', '확정')
    expect(['name', 'fields.basis', 'owner', 'link:REQ_ITEM:out'].map((f) => dev.cell(signed, f))).toEqual([false, false, false, true])
    expect(dev.remove(signed)).toBe(false)
    expect(dev.why(signed)).toBe(SIGNED_OFF)
    expect(dev.why(item('IT_REQ', true, { status: '검토중' }))).toBeNull()
    expect(canEditCell(user('DEV'), signed, 'name', '확정')).toBe(false)
    expect(canEditCell(user('DEV'), signed, 'name')).toBe(true)
    for (const who of [listRights(user('BA'), 'IT_REQ', '확정'), listRights({ ...user('ADMIN'), bizIds: [] }, 'IT_REQ', '확정')]) {
      expect(who.cell(signed, 'name')).toBe(true)
      expect(who.remove(signed)).toBe(true)
      expect(who.why(signed)).toBeNull()
    }
  })
})
