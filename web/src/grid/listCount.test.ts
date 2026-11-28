import { describe, expect, it } from 'vitest'
import { bizPart, countLabel, rowsBesides } from './listCount'
import { GRID_COLS, gridContext, gridItem } from './testing'
import { distinctValues, DEFAULT_VIEW } from './viewModel'

describe('countLabel', () => {
  it('says what the shown rows are counted by, and the whole list beside', () => {
    expect(countLabel(20027, 20027, [])).toBe('20,027건')
    expect(countLabel(1680, 20027, ['수신 업무'])).toBe('수신 업무 1,680건 (전체 20,027건)')
    expect(countLabel(60, 20027, ['수신 업무', '필터'])).toBe('수신 업무 · 필터 60건 (전체 20,027건)')
    expect(countLabel(60, 200, [])).toBe('60건 (전체 200건)')
  })
})

describe('bizPart', () => {
  it('names the 업무 once, whether or not its name already says 업무', () => {
    expect(bizPart('수신')).toBe('수신 업무')
    expect(bizPart('수신 업무')).toBe('수신 업무')
    expect(bizPart('업무 0')).toBe('업무 0')
  })
})

describe('rowsBesides', () => {
  it('the filter checklist counts within the list as it is, but for the column\'s own condition', () => {
    const items = [
      gridItem(1, { bizId: 3, status: '작성중', name: '가' }), gridItem(2, { bizId: 3, status: '검토중', name: '가' }),
      gridItem(3, { bizId: 3, status: '작성중', name: '나' }), gridItem(4, { bizId: 4, status: '작성중', name: '가' }),
    ]
    const view = { ...DEFAULT_VIEW, filters: [{ key: 'status', op: 'in' as const, value: ['작성중'] }, { key: 'name', op: 'contains' as const, value: '가' }] }
    const rows = rowsBesides(items, view, GRID_COLS, { cells: gridContext(), bizId: 3 }, 'status')
    expect(rows.map((i) => i.id)).toEqual([1, 2])
    const counts = distinctValues(rows, GRID_COLS.find((c) => c.key === 'status')!, gridContext())
    expect(counts.map((v) => [v.label, v.count])).toEqual([['작성중', 1], ['검토중', 1]])
  })
})
