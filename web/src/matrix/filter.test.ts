import { describe, expect, it } from 'vitest'
import type { MatrixItem, MatrixRow, TraceMatrixView } from '../api/types'
import { filterGaps, filterNotApplicable, filterRows, readFilter, undocumentedByBiz, writeFilter, type MatrixFilter } from './filter'

const item = (id: number, type: string, over: Partial<MatrixItem> = {}): MatrixItem => ({
  id, type, code: `${type}-${id}`, name: '', status: '', origin: '', bizId: null, systemId: null, parentId: null, ...over,
})

// 업무 1 and 2, systems 10 and 20.
const H1 = item(1, 'BIZ_REQ', { bizId: 1 })
const B1 = item(2, 'BA_REQ', { bizId: 2, systemId: 20 })
const S1 = item(3, 'SCREEN', { bizId: 2, origin: '신규' })
const H2 = item(4, 'BIZ_REQ', { bizId: 2 })
const B3 = item(5, 'BA_REQ', { bizId: 1, systemId: 10 })
const P1 = item(6, 'PROGRAM', { bizId: 1, origin: '현행' })
const T1 = item(7, 'TABLE', { bizId: 1, origin: '현행' })
const C1 = item(8, 'TABLE_COLUMN', { bizId: 1, origin: '변경', parentId: 7 })
const H4 = item(9, 'BIZ_REQ', { bizId: 1 })
const B4 = item(10, 'BA_REQ', { bizId: 1 })
const U1 = item(11, 'UNIT_TEST', { bizId: 1, origin: '신규' })
const X = item(12, 'SCREEN', { origin: '현행' })

const r1: MatrixRow = { goal: null, biz: H1.id, req: B1.id, cells: { SCREEN: [S1.id] }, tests: [] }
const r2: MatrixRow = { goal: null, biz: H2.id, req: null, cells: {}, tests: [] }
const r3: MatrixRow = { goal: null, biz: null, req: B3.id, cells: { PROGRAM: [P1.id], TABLE: [C1.id] }, tests: [] }
const r4: MatrixRow = { goal: null, biz: H4.id, req: B4.id, cells: {}, tests: [U1.id] }

const view: TraceMatrixView = {
  at: '2026-11-25T01:00:00Z',
  columns: [{ type: 'SCREEN', label: '화면' }, { type: 'PROGRAM', label: '프로그램' }, { type: 'TABLE', label: '테이블' }],
  items: Object.fromEntries([H1, B1, S1, H2, B3, P1, T1, C1, H4, B4, U1, X].map((i) => [String(i.id), i])),
  rows: [r1, r2, r3, r4],
  gaps: [
    { gap: 'BIZ_WITHOUT_BA', label: 'BA 요구사항 없는 현업 요구사항', ids: [H2.id] },
    { gap: 'UNDOCUMENTED', label: '필수 칸 빈 항목', ids: [S1.id, H1.id, C1.id, X.id] },
  ],
  notApplicable: [],
}

const NONE: MatrixFilter = { bizId: null, systemId: null, origin: null }

describe('filterRows', () => {
  it('keeps every row when nothing is chosen', () => {
    expect(filterRows(view, NONE)).toEqual([r1, r2, r3, r4])
  })

  it('matches 업무 through the BA requirement, or the 현업 requirement of a row without one', () => {
    expect(filterRows(view, { ...NONE, bizId: 1 })).toEqual([r3, r4])
    expect(filterRows(view, { ...NONE, bizId: 2 })).toEqual([r1, r2])
  })

  it('matches 현행 시스템 the same way', () => {
    expect(filterRows(view, { ...NONE, systemId: 20 })).toEqual([r1])
    expect(filterRows(view, { ...NONE, systemId: 10 })).toEqual([r3])
  })

  it('keeps the rows with a 산출물 of the 구분, a child counted by its own', () => {
    expect(filterRows(view, { ...NONE, origin: '신규' })).toEqual([r1])
    expect(filterRows(view, { ...NONE, origin: '변경' })).toEqual([r3])
    expect(filterRows(view, { ...NONE, bizId: 1, origin: '현행' })).toEqual([r3])
  })
})

describe('filterGaps', () => {
  it('matches 업무 and 현행 시스템 through the gap item itself and keeps every kind', () => {
    expect(filterGaps(view, { ...NONE, bizId: 1 })).toEqual([
      { gap: 'BIZ_WITHOUT_BA', label: 'BA 요구사항 없는 현업 요구사항', ids: [] },
      { gap: 'UNDOCUMENTED', label: '필수 칸 빈 항목', ids: [H1.id, C1.id] },
    ])
    expect(filterGaps(view, { ...NONE, bizId: 2 }).map((g) => g.ids)).toEqual([[H2.id], [S1.id]])
    expect(filterGaps(view, { ...NONE, systemId: 20 }).map((g) => g.ids)).toEqual([[], []])
  })

  it('does not apply 구분', () => {
    expect(filterGaps(view, { ...NONE, origin: '신규' })).toEqual(view.gaps)
  })
})

describe('filterNotApplicable', () => {
  const na = (id: number) => ({ id, gap: 'NEW_WITHOUT_REQ', reason: '기술 컬럼', by: '박BA', at: '2026-11-25T01:00:00Z' })
  const marked = { ...view, notApplicable: [na(S1.id), na(C1.id), na(X.id)] }

  it('places a 해당 없음 item as a gap item, through itself, and does not apply 구분', () => {
    expect(filterNotApplicable(marked, NONE).map((n) => n.id)).toEqual([S1.id, C1.id, X.id])
    expect(filterNotApplicable(marked, { ...NONE, bizId: 1 }).map((n) => n.id)).toEqual([C1.id])
    expect(filterNotApplicable(marked, { ...NONE, bizId: 2, origin: '현행' }).map((n) => n.id)).toEqual([S1.id])
  })
})

describe('undocumentedByBiz', () => {
  it('counts the items per 업무, null for none', () => {
    expect(undocumentedByBiz([S1.id, H1.id, C1.id, X.id], view.items)).toEqual(new Map<number | null, number>([[2, 1], [1, 2], [null, 1]]))
  })
})

describe('the filter in the URL', () => {
  it('reads 업무, 시스템 and 구분, and ignores what is not one', () => {
    expect(readFilter(new URLSearchParams('biz=3&system=7&origin=신규&tab=gaps'))).toEqual({ bizId: 3, systemId: 7, origin: '신규' })
    expect(readFilter(new URLSearchParams('biz=abc&system=-1&origin=기타'))).toEqual(NONE)
  })

  it('writes the filter over the other parameters, leaving out what is not chosen', () => {
    const out = writeFilter(new URLSearchParams('tab=gaps&biz=3'), { bizId: null, systemId: 5, origin: '변경' })
    expect(out.toString()).toBe(new URLSearchParams('tab=gaps&system=5&origin=변경').toString())
    expect(readFilter(out)).toEqual({ bizId: null, systemId: 5, origin: '변경' })
  })
})
