import { describe, expect, it } from 'vitest'
import type { ResolvedTemplate, SessionUser } from '../../api/types'
import type { Meta } from '../../meta'
import type { PreviewRow } from './api'
import {
  bizChoices, canImport, changeLines, columnIndex, columnLetter, columnOf, importTargets, orderRows, rowPlace, startRequest,
  usableDefaults, withColumn,
} from './model'

const meta: Meta = {
  itemTypes: [
    { code: 'GOAL', label: 'RFP 요구사항', autoPrefix: 'GOAL-', parent: null, kind: 'REQUIREMENT', defaultStatuses: [], workflow: false, body: 'FIELDS' },
    { code: 'BIZ_REQ', label: '현업 요구사항', autoPrefix: 'REQ-H-', parent: null, kind: 'REQUIREMENT', defaultStatuses: [], workflow: true, body: 'FIELDS' },
    { code: 'BA_REQ', label: 'BA 요구사항', autoPrefix: 'REQ-B-', parent: null, kind: 'REQUIREMENT', defaultStatuses: [], workflow: true, body: 'FIELDS' },
    { code: 'SCREEN', label: '화면', autoPrefix: 'TMP-SCR-', parent: null, kind: 'DELIVERABLE', defaultStatuses: [], workflow: false, body: 'FIELDS' },
    { code: 'SCREEN_IO', label: '화면 IO 항목', autoPrefix: 'SIO-', parent: 'SCREEN', kind: 'CHILD', defaultStatuses: [], workflow: false, body: 'FIELDS' },
  ],
  linkTypes: [{ code: 'USES', pairs: [['SCREEN', 'PROGRAM']], forwardLabel: '사용 프로그램', reverseLabel: '사용 화면', lateral: false,
    maxIncomingPerTarget: null, attrKeys: [] }],
  roles: [], fieldTypes: [], build: 'dev',
}

const screenTemplate: ResolvedTemplate = {
  type: 'SCREEN', version: 1, statuses: ['작성중', '작성완료'],
  fields: [
    { key: 'screen_type', label: '화면유형', type: 'SELECT', options: { choices: ['조회', '등록'] }, required: true, bizId: null },
    { key: 'functions', label: '기능 구분', type: 'MULTI_SELECT', options: { choices: ['조회', '출력'] }, required: false, bizId: null },
    { key: 'mg_only', label: '증거금 전용', type: 'TEXT', options: {}, required: false, bizId: 7 },
  ],
}

const user = (role: SessionUser['role'], bizIds: number[] = []): SessionUser =>
  ({ id: 1, login: 'u', displayName: '사용자', role, roleLabel: role, bizIds, mustChangePassword: false, capabilities: [] })
const type = (code: string) => meta.itemTypes.find((t) => t.code === code)

const row = (rowNum: number, action: PreviewRow['action'], extra: Partial<PreviewRow> = {}): PreviewRow =>
  ({ sheet: 0, rowNum, action, code: `C${rowNum}`, changes: {}, errors: [], note: null, ...extra })

describe('column letters', () => {
  it('names columns as Excel does and reads letters back', () => {
    expect([0, 8, 20, 25, 26, 701, 702].map(columnLetter)).toEqual(['A', 'I', 'U', 'Z', 'AA', 'ZZ', 'AAA'])
    expect(['a', 'I', ' u ', 'AA', 'ZZ', 'AAA'].map(columnIndex)).toEqual([0, 8, 20, 26, 701, 702])
    expect(['', '1', 'A1', '가'].map(columnIndex)).toEqual([null, null, null, null])
  })
})

describe('canImport', () => {
  it('follows who may add items of the type', () => {
    expect(canImport(user('ADMIN'), type('SCREEN'))).toBe(true)
    expect(canImport(user('VIEWER', [1]), type('SCREEN'))).toBe(false)
    expect(canImport(user('BUSINESS'), type('BIZ_REQ'))).toBe(true)
    expect(canImport(user('BUSINESS', [1]), type('SCREEN'))).toBe(true)
    expect(canImport(user('BUSINESS', [1]), type('PROGRAM'))).toBe(false)
    expect(canImport(user('BA'), type('GOAL'))).toBe(true)
    expect(canImport(user('BA'), type('SCREEN'))).toBe(false)
    expect(canImport(user('BA', [3]), type('SCREEN'))).toBe(true)
    expect(canImport(user('DEV', [3]), type('SCREEN'))).toBe(true)
    expect(canImport(user('DEV', [3]), type('BA_REQ'))).toBe(false)
    expect(canImport(null, type('SCREEN'))).toBe(false)
    expect(canImport(user('ADMIN'), undefined)).toBe(false)
  })

  it('offers as default 업무 only those the user may add to', () => {
    const list = [{ id: 1, code: 'AC', name: '회계', active: true }, { id: 3, code: 'MG', name: '증거금', active: true }]
    expect(bizChoices(user('ADMIN'), list, 'SCREEN').map((b) => b.id)).toEqual([1, 3])
    expect(bizChoices(user('BA', [3]), list, 'SCREEN').map((b) => b.id)).toEqual([3])
    expect(bizChoices(user('BA', [3]), list, 'GOAL').map((b) => b.id)).toEqual([1, 3])
    expect(bizChoices(user('BUSINESS'), list, 'BIZ_REQ').map((b) => b.id)).toEqual([1, 3])
    expect(bizChoices(user('DEV', [3]), list, 'BA_REQ')).toEqual([])
  })
})

describe('usableDefaults', () => {
  const list = [{ id: 1, code: 'AC', name: '회계', active: true }, { id: 3, code: 'MG', name: '증거금', active: true }]
  const systems = [{ id: 9, name: 'WINGS+', sortKey: 'a' }]
  const saved = (defaults: Record<string, unknown>) => ({ ...startRequest('SCREEN'), defaults })

  it("drops another user's 기본 업무 and a 시스템 that is gone, saying so", () => {
    const fit = usableDefaults(saved({ biz: 3, system: 12, origin: 'CURRENT' }), [list[0]], list, systems)
    expect(fit.request.defaults).toEqual({ origin: 'CURRENT' })
    expect(fit.notices).toEqual([
      '저장된 매핑의 기본 업무(증거금)는 사용할 수 없어 비웠습니다.',
      '저장된 매핑의 기본 현행 시스템(#12)은 더 이상 없어 비웠습니다.',
    ])
    expect(usableDefaults(saved({ biz: 'MG', system: '옛 시스템' }), [list[0]], list, systems).notices).toEqual([
      '저장된 매핑의 기본 업무(증거금)는 사용할 수 없어 비웠습니다.',
      '저장된 매핑의 기본 현행 시스템(옛 시스템)은 더 이상 없어 비웠습니다.',
    ])
    expect(usableDefaults(saved({ biz: 99 }), list, list, systems).notices).toEqual(['저장된 매핑의 기본 업무(#99)는 사용할 수 없어 비웠습니다.'])
  })

  it('keeps what the user may use, by id', () => {
    const fit = usableDefaults(saved({ biz: 'AC', system: 'WINGS+', origin: 'NEW' }), list, list, systems)
    expect(fit.request.defaults).toEqual({ biz: 1, system: 9, origin: 'NEW' })
    expect(fit.notices).toEqual([])
    expect(usableDefaults(saved({}), [], list, []).notices).toEqual([])
  })
})

describe('importTargets', () => {
  it('lists the core fields with the list labels, the template fields and one mark target per multi-select choice', () => {
    const t = importTargets(meta, screenTemplate, 'SCREEN', null)
    expect(t.map((x) => x.target)).toEqual([
      'code', 'name', 'biz', 'system', 'origin', 'owner', 'status', 'fields.screen_type', 'fields.functions',
      'fields.functions=조회', 'fields.functions=출력', 'link:USES:out',
    ])
    expect(t.find((x) => x.target === 'link:USES:out')).toMatchObject({ label: '사용 프로그램', link: true })
    expect(t.find((x) => x.target === 'code')?.label).toBe('화면ID')
    expect(t.find((x) => x.target === 'origin')?.label).toBe('구분')
    expect(t.find((x) => x.target === 'fields.functions=출력')).toMatchObject({ label: '기능 구분: 출력 (표시)', mark: true })
    expect(importTargets(meta, screenTemplate, 'SCREEN', 7).map((x) => x.target)).toContain('fields.mg_only')
  })

  it('gives a child list its parent code and neither 업무 nor 상태', () => {
    const io: ResolvedTemplate = { type: 'SCREEN_IO', version: 1, statuses: [], fields: [] }
    expect(importTargets(meta, io, 'SCREEN_IO', null).map((x) => [x.target, x.label])).toEqual([
      ['code', '항목ID'], ['name', '항목명'], ['parent', '화면ID'], ['system', '현행 시스템'], ['origin', '구분'], ['owner', '담당자'],
    ])
  })
})

describe('mapping edits', () => {
  it('sets one column per target and keeps the others', () => {
    const m = [{ col: 0, target: 'code' }, { col: 1, target: 'name' }, { col: 5, target: 'fields.functions' }, { col: 6, target: 'fields.functions' }]
    expect(columnOf(m, 'fields.functions')).toBe(5)
    expect(columnOf(m, 'status')).toBeNull()
    expect(withColumn(m, 'name', 3)).toEqual([{ col: 0, target: 'code' }, { col: 3, target: 'name' }, { col: 5, target: 'fields.functions' },
      { col: 6, target: 'fields.functions' }])
    expect(withColumn(m, 'fields.functions', null)).toEqual([{ col: 0, target: 'code' }, { col: 1, target: 'name' }])
    expect(withColumn(m, 'status', 2)).toContainEqual({ col: 2, target: 'status' })
  })
})

describe('preview rows', () => {
  it('puts errors first, keeps file order otherwise, and filters by action', () => {
    const rows = [row(2, 'CREATE'), row(3, 'ERROR'), row(4, 'SKIP'), row(5, 'UPDATE'), row(6, 'ERROR')]
    expect(orderRows(rows, 'ALL').map((r) => r.rowNum)).toEqual([3, 6, 2, 4, 5])
    expect(orderRows(rows, 'SKIP').map((r) => r.rowNum)).toEqual([4])
    expect(orderRows(rows, 'ERROR').map((r) => r.rowNum)).toEqual([3, 6])
  })

  it('names the row by sheet only when the import reads several', () => {
    const sheets = [{ index: 0, name: '화면정의', rowCount: 9, colCount: 2, sample: [] }, { index: 1, name: '둘째', rowCount: 3, colCount: 2, sample: [] }]
    expect(rowPlace(row(3, 'CREATE'), sheets, false)).toBe('3행')
    expect(rowPlace({ ...row(3, 'CREATE'), sheet: 1 }, sheets, true)).toBe('둘째 3행')
  })

  it('says what changes, by label', () => {
    const labels = new Map([['name', '화면명'], ['fields.job_no', '업무번호']])
    expect(changeLines(row(2, 'UPDATE', { changes: { name: ['전표입력', '전표 입력'], 'fields.job_no': [null, '0101'] } }), labels))
      .toEqual(['화면명: 전표입력 → 전표 입력', '업무번호: (빈 값) → 0101'])
    expect(changeLines(row(2, 'CREATE', { changes: { name: [null, '전표입력'], 'fields.x': [null, 'y'] } }), labels))
      .toEqual(['화면명: 전표입력', 'fields.x: y'])
  })
})
