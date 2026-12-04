import { describe, expect, it } from 'vitest'
import type { FieldDef, ResolvedTemplate } from '../api/types'
import type { Meta } from '../meta'
import { TEST_META } from '../panels/testing'
import { cellText, makeCellContext, withUsedChanges } from './cells'
import { buildColumns, originLabel, USED_CHANGES, withUsedColumn } from './columns'
import { gridItem } from './testing'
import { applyView, DEFAULT_VIEW, hiddenColumns, moveColumn, normalizeView, resizeColumn, setHidden, type ViewState } from './viewModel'

const DELIVERABLES = ['ENTITY', 'SCREEN', 'PROGRAM', 'INTERFACE', 'TABLE', 'UNIT_TEST']
const CHILDREN = ['ENTITY_ATTR', 'SCREEN_IO', 'PROGRAM_IO', 'TABLE_COLUMN']

/** The parts of GET /api/meta these tests touch, as req.meta.MetaController writes them. */
const meta: Meta = {
  itemTypes: [
    { code: 'GOAL', label: 'RFP 요구사항', autoPrefix: 'GOAL-', parent: null, kind: 'REQUIREMENT', defaultStatuses: ['진행중', '완료'], workflow: false, body: 'FIELDS' },
    { code: 'BA_REQ', label: 'BA 요구사항', autoPrefix: 'REQ-B-', parent: null, kind: 'REQUIREMENT', defaultStatuses: ['작성중'], workflow: true, body: 'FIELDS' },
    { code: 'SCREEN', label: '화면', autoPrefix: 'TMP-SCR-', parent: null, kind: 'DELIVERABLE', defaultStatuses: ['작성중', '검토중', '작성완료'], workflow: false, body: 'FIELDS', done: '작성완료' },
    { code: 'SCREEN_IO', label: '화면 IO 항목', autoPrefix: 'SIO-', parent: 'SCREEN', kind: 'CHILD', defaultStatuses: [], workflow: false, body: 'FIELDS' },
    { code: 'ENTITY', label: '엔터티', autoPrefix: 'ENT-', parent: null, kind: 'DELIVERABLE', defaultStatuses: ['작성중'], workflow: false, body: 'FIELDS' },
  ],
  linkTypes: [
    { code: 'GOAL_REQ', pairs: [['GOAL', 'BIZ_REQ']], forwardLabel: '현업 요구사항', reverseLabel: 'RFP 요구사항', lateral: false, maxIncomingPerTarget: 1, attrKeys: [] },
    { code: 'REFINES', pairs: [['BIZ_REQ', 'BA_REQ']], forwardLabel: 'BA 요구사항', reverseLabel: '현업 요구사항', lateral: false, maxIncomingPerTarget: null, attrKeys: [] },
    { code: 'REQ_ITEM', pairs: [...DELIVERABLES, ...CHILDREN].map((t) => ['BA_REQ', t] as [string, string]), forwardLabel: '산출물', reverseLabel: '관련 요구사항', lateral: false, maxIncomingPerTarget: null, attrKeys: [] },
    { code: 'USES', pairs: [['SCREEN', 'PROGRAM'], ['PROGRAM', 'PROGRAM'], ['PROGRAM', 'TABLE'], ['PROGRAM', 'INTERFACE']], forwardLabel: '사용', reverseLabel: '사용처', lateral: false, maxIncomingPerTarget: null, attrKeys: ['crud'] },
    { code: 'MAPS', pairs: [['ENTITY', 'TABLE']], forwardLabel: '물리 테이블', reverseLabel: '논리 엔터티', lateral: false, maxIncomingPerTarget: null, attrKeys: [] },
    { code: 'TESTS', pairs: DELIVERABLES.filter((t) => t !== 'UNIT_TEST').map((t) => [t, 'UNIT_TEST'] as [string, string]), forwardLabel: '단위테스트', reverseLabel: '테스트 대상', lateral: false, maxIncomingPerTarget: null, attrKeys: [] },
    { code: 'ERD_REL', pairs: [['ENTITY', 'ENTITY'], ['TABLE', 'TABLE']], forwardLabel: '관계', reverseLabel: '관계', lateral: true, maxIncomingPerTarget: null, attrKeys: ['cardinality', 'label'] },
  ],
  roles: [],
  fieldTypes: ['TEXT', 'LONG_TEXT', 'NUMBER', 'DATE', 'SELECT', 'MULTI_SELECT', 'USER', 'BOOLEAN', 'ITEM_REF'],
  build: 'dev',
}

function field(key: string, label: string, extra: Partial<FieldDef> = {}): FieldDef {
  return { key, label, type: 'TEXT', options: {}, required: false, bizId: null, ...extra }
}

const screenTemplate: ResolvedTemplate = {
  type: 'SCREEN',
  version: 3,
  statuses: ['작성중', '검토중', '작성완료'],
  fields: [
    field('screen_type', '화면유형', { type: 'SELECT', required: true, options: { choices: ['조회', '등록'] } }),
    field('content', '화면 내용', { type: 'LONG_TEXT', required: true }),
    field('mg_only', '증거금 전용', { bizId: 7 }),
  ],
}

const keys = (cols: { key: string }[]) => cols.map((c) => c.key)

describe('buildColumns', () => {
  it('a 프로그램 list shows 쓰는 것 변경 after its status, counted from the cells\' context; no other list has it', () => {
    const program = { ...screenTemplate, type: 'PROGRAM' }
    expect(keys(buildColumns(meta, program, 'PROGRAM', null)), 'not in the export mirror').not.toContain(USED_CHANGES)
    const cols = withUsedColumn('PROGRAM', buildColumns(meta, program, 'PROGRAM', null))
    const used = cols.find((c) => c.key === USED_CHANGES)!
    expect(used.label).toBe('쓰는 것 변경')
    expect(used.defaultHidden).toBeUndefined()
    expect(keys(cols).indexOf(USED_CHANGES)).toBe(keys(cols).indexOf('status') + 1)
    expect(keys(withUsedColumn('SCREEN', buildColumns(meta, screenTemplate, 'SCREEN', null)))).not.toContain(USED_CHANGES)
    const ctx = withUsedChanges(makeCellContext({ kind: 'DELIVERABLE', meta, links: [], bizList: [] }), new Map([[1, 3]]))
    expect(cellText(used, gridItem(1), ctx)).toBe('3')
    expect(cellText(used, gridItem(2), ctx)).toBe('')
  })

  it('SCREEN with biz=null excludes biz-added fields and includes 관련 요구사항, 사용, 단위테스트 link columns', () => {
    const cols = buildColumns(meta, screenTemplate, 'SCREEN', null)
    expect(keys(cols)).not.toContain('fields.mg_only')
    const links = cols.filter((c) => c.kind === 'link')
    expect(links.map((c) => [c.key, c.label])).toEqual([
      ['link:REQ_ITEM:in', '관련 요구사항'],
      ['link:USES:out', '사용'],
      ['link:TESTS:out', '단위테스트'],
    ])
    expect(links.every((c) => !c.readOnly)).toBe(true) // a link cell takes codes (F22)
  })

  it('a field\'s 칸 설명 goes to its column, and a field without one leaves the column without', () => {
    const template: ResolvedTemplate = { ...screenTemplate, fields: [field('screen_type', '화면유형', { help: '조회 또는 등록' }), field('content', '화면 내용')] }
    const cols = buildColumns(meta, template, 'SCREEN', null)
    expect(cols.find((c) => c.key === 'fields.screen_type')?.help).toBe('조회 또는 등록')
    expect(cols.find((c) => c.key === 'fields.content')).not.toHaveProperty('help')
    expect(cols.find((c) => c.key === 'name')).not.toHaveProperty('help')
  })

  it('puts the columns in the documented order', () => {
    expect(keys(buildColumns(meta, screenTemplate, 'SCREEN', null))).toEqual([
      'rowNum', 'code', 'name', 'biz', 'system', 'originLabel', 'owner', 'status',
      'fields.screen_type', 'fields.content',
      'link:REQ_ITEM:in', 'link:USES:out', 'link:TESTS:out',
      'count:attachments', 'count:comments', 'count:impact', 'count:ai', 'count:proposals',
    ])
  })

  it('the types a 현행 분석 writes, and their rows, get its two hidden counts; the others do not', () => {
    const screen = buildColumns(meta, screenTemplate, 'SCREEN', null)
    expect(screen.find((c) => c.key === 'count:ai')).toMatchObject({ kind: 'count', label: 'AI 검토 전', readOnly: true, defaultHidden: true })
    expect(screen.find((c) => c.key === 'count:proposals')).toMatchObject({ kind: 'count', label: '제안', defaultHidden: true })
    expect(keys(buildColumns(meta, { type: 'SCREEN_IO', version: 1, statuses: [], fields: [] }, 'SCREEN_IO', null))).toContain('count:ai')
    expect(keys(buildColumns(meta, { type: 'BA_REQ', version: 1, statuses: [], fields: [] }, 'BA_REQ', null))).not.toContain('count:ai')
  })

  it('a selected 업무 adds its own fields, marked with that 업무', () => {
    const cols = buildColumns(meta, screenTemplate, 'SCREEN', 7)
    expect(cols.find((c) => c.key === 'fields.mg_only')?.bizId).toBe(7)
    expect(cols.find((c) => c.key === 'fields.content')?.bizId).toBeNull()
    expect(keys(buildColumns(meta, screenTemplate, 'SCREEN', 7))).toContain('fields.mg_only')
    expect(keys(buildColumns(meta, screenTemplate, 'SCREEN', 8))).not.toContain('fields.mg_only')
  })

  it('a type with a workflow shows its status read-only; the others keep it editable (P1)', () => {
    const ba = buildColumns(meta, { type: 'BA_REQ', version: 1, statuses: ['작성중', '확인요청'], fields: [] }, 'BA_REQ', null)
    expect(ba.find((c) => c.key === 'status')).toMatchObject({ readOnly: true, choices: ['작성중', '확인요청'] })
    expect(buildColumns(meta, screenTemplate, 'SCREEN', null).find((c) => c.key === 'status')?.readOnly).toBe(false)
  })

  it('status column absent for SCREEN_IO', () => {
    const cols = buildColumns(meta, { type: 'SCREEN_IO', version: 1, statuses: [], fields: [] }, 'SCREEN_IO', null)
    expect(keys(cols)).not.toContain('status')
    expect(keys(cols)).toContain('link:REQ_ITEM:in')
  })

  it('carries field types, choices, required and read-only flags', () => {
    const cols = buildColumns(meta, screenTemplate, 'SCREEN', null)
    const byKey = new Map(cols.map((c) => [c.key, c]))
    expect(byKey.get('fields.screen_type')).toMatchObject({ kind: 'field', fieldType: 'SELECT', required: true, readOnly: false, choices: ['조회', '등록'] })
    expect(byKey.get('status')).toMatchObject({ kind: 'core', fieldType: 'SELECT', choices: ['작성중', '검토중', '작성완료'], done: '작성완료',
      hint: '필수 칸을 모두 채워야 작성완료로 바꿉니다. 작성완료에서 바꿀 때는 사유를 적고, 사유는 댓글로 남습니다.' })
    expect(byKey.get('originLabel')).toMatchObject({ label: '구분', readOnly: true,
      hint: '현행, 변경, 신규입니다. 구분은 BA 요구사항과 이으면 변경이 됩니다. 신규는 엑셀 가져오기에서 정합니다.' })
    expect(byKey.get('link:REQ_ITEM:in')).toMatchObject({ readOnly: false,
      hint: '관련 요구사항입니다. 코드를 쉼표나 줄바꿈으로 나눠 적습니다. 칸에서 지운 코드는 연결이 끊깁니다.' })
    expect(byKey.get('count:attachments')).toMatchObject({ kind: 'count', label: '첨부', readOnly: true })
    expect(byKey.get('count:impact')).toMatchObject({ kind: 'count', label: '영향', readOnly: true })
    expect(byKey.get('name')).toMatchObject({ label: '화면명', readOnly: false })
    expect(byKey.get('rowNum')).toMatchObject({ readOnly: true })
  })

  it('a child list keeps 업무 read-only: it follows the parent', () => {
    const cols = buildColumns(meta, { type: 'SCREEN_IO', version: 1, statuses: [], fields: [] }, 'SCREEN_IO', null)
    expect(cols.find((c) => c.key === 'biz')?.readOnly).toBe(true)
  })

  it('a child list shows its parent\'s code right after the name, under the parent\'s code header', () => {
    const cols = buildColumns(meta, { type: 'SCREEN_IO', version: 1, statuses: [], fields: [] }, 'SCREEN_IO', null)
    expect(keys(cols).slice(0, 5)).toEqual(['rowNum', 'code', 'name', 'parent', 'biz'])
    expect(cols.find((c) => c.key === 'parent')).toMatchObject({ label: '화면ID', kind: 'core', readOnly: true })
    expect(keys(buildColumns(meta, screenTemplate, 'SCREEN', null))).not.toContain('parent')
  })

  it('a lateral link type gets one column', () => {
    const cols = buildColumns(meta, { type: 'ENTITY', version: 1, statuses: [], fields: [] }, 'ENTITY', null)
    expect(cols.filter((c) => c.key.startsWith('link:ERD_REL')).map((c) => [c.key, c.label])).toEqual([['link:ERD_REL:out', '관계']])
    expect(keys(cols)).toContain('link:MAPS:out')
  })

  it('an IT 요건 list: 요건ID and 요건명, its fixed statuses editable, its links to 산출물, one RFP 요구사항 and BA 요구사항', () => {
    const cols = buildColumns(TEST_META, { type: 'IT_REQ', version: 1, statuses: ['작성중', '검토중', '확정'], fields: [] }, 'IT_REQ', null)
    expect(cols.slice(1, 3).map((c) => c.label)).toEqual(['요건ID', '요건명'])
    expect(cols.find((c) => c.key === 'status')).toMatchObject({ readOnly: false, choices: ['작성중', '검토중', '확정'] })
    expect(keys(cols)).not.toContain('originLabel')
    expect(cols.filter((c) => c.kind === 'link').map((c) => [c.key, c.label])).toEqual([
      ['link:REQ_ITEM:out', '산출물'],
      ['link:GOAL_IT:in', 'RFP 요구사항'],
      ['link:IT_BA:out', '관련 BA 요구사항'],
    ])
  })

  it('requirements have no 구분 column (OriginLabel is blank for them)', () => {
    const cols = buildColumns(meta, { type: 'BA_REQ', version: 1, statuses: ['작성중'], fields: [] }, 'BA_REQ', null)
    expect(keys(cols)).not.toContain('originLabel')
    expect(cols.filter((c) => c.kind === 'link').map((c) => [c.key, c.label])).toEqual([
      ['link:REFINES:in', '현업 요구사항'],
      ['link:REQ_ITEM:out', '산출물'],
    ])
  })
})

describe('첨부, 댓글 and 영향 (and on a 현행 분석 type, AI 검토 전 and 제안)', () => {
  const base = buildColumns(meta, screenTemplate, 'SCREEN', null)
  const COUNTS = ['count:attachments', 'count:comments', 'count:impact', 'count:ai', 'count:proposals']
  const shown = (v: ViewState) => keys(applyView(base, v).columns)
  const reload = (v: ViewState) => normalizeView(JSON.parse(JSON.stringify(v)))

  it('start hidden, and the column menu lists them among the hidden columns', () => {
    for (const k of COUNTS) expect(shown(DEFAULT_VIEW)).not.toContain(k)
    expect(keys(hiddenColumns(base, DEFAULT_VIEW))).toEqual(COUNTS)
  })

  it('stay hidden when another column is resized or moved', () => {
    const v = moveColumn(resizeColumn(DEFAULT_VIEW, base, 'name', 300), base, 'status', 'code')
    for (const k of COUNTS) expect(shown(reload(v))).not.toContain(k)
  })

  it('one shown from the menu stays shown after a reload, the others stay hidden', () => {
    const v = reload(setHidden(DEFAULT_VIEW, base, 'count:comments', false))
    expect(shown(v).at(-1)).toBe('count:comments')
    expect(keys(hiddenColumns(base, v))).toEqual(['count:attachments', 'count:impact', 'count:ai', 'count:proposals'])
  })

  it('a view saved before they started hidden keeps them as it saved them', () => {
    const saved = normalizeView({ columns: base.slice(1).map((c) => ({ key: c.key, width: c.width, hidden: false })) })
    expect(shown(saved).slice(-5)).toEqual(COUNTS)
  })
})

describe('현행 시스템', () => {
  it('is left out when the project has fewer than two', () => {
    expect(keys(buildColumns(meta, screenTemplate, 'SCREEN', null, { system: false }))).not.toContain('system')
  })

  it('with two or more, sits after 업무 and says what it is', () => {
    const cols = buildColumns(meta, screenTemplate, 'SCREEN', null, { system: true })
    expect(keys(cols).slice(3, 5)).toEqual(['biz', 'system'])
    expect(cols.find((c) => c.key === 'system')).toMatchObject({
      label: '현행 시스템', hint: '이 항목이 지금 있는 현행 시스템입니다. 관리자가 정한 목록에서 고릅니다.',
    })
  })
})

describe('originLabel mirrors req.link.OriginLabel', () => {
  it('is blank for requirements', () => {
    expect(originLabel('REQUIREMENT', 'NEW', 3)).toBe('')
  })
  it('is 신규 for NEW items whatever their links', () => {
    expect(originLabel('DELIVERABLE', 'NEW', 0)).toBe('신규')
    expect(originLabel('CHILD', 'NEW', 2)).toBe('신규')
  })
  it('is 변경 with an incoming REQ_ITEM link and 현행 without', () => {
    expect(originLabel('DELIVERABLE', 'CURRENT', 1)).toBe('변경')
    expect(originLabel('DELIVERABLE', 'CURRENT', 0)).toBe('현행')
  })
})
