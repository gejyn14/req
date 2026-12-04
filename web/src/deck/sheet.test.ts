import { describe, expect, it } from 'vitest'
import { pickPlanFile, type SheetGrid } from './api'
import { column, laySheet, looksNumeric } from './sheet'

const grid = (over: Partial<SheetGrid> = {}): SheetGrid => ({
  widths: [64, 64, 64, 64],
  cells: [
    { r: 0, c: 0, v: '주문 예외사항', s: 0 },
    { r: 1, c: 0, v: '구분', s: 1 },
    { r: 2, c: 3, v: '내부용', s: 0 },
  ],
  merges: [[0, 0, 0, 2]],
  styles: [],
  hiddenRows: [],
  hiddenCols: [3],
  ...over,
})

describe('laySheet', () => {
  it('draws a merged range as one cell over the columns shown and leaves the hidden column out', () => {
    const laid = laySheet(grid(), 3, 4, 300, false)
    expect(laid.cols).toEqual([0, 1, 2])
    expect(laid.rows[0].cells).toEqual([{ c: 0, cell: grid().cells[0], rowSpan: 1, colSpan: 3 }])
    expect(laid.rows[2].cells.map((x) => x.c)).toEqual([0, 1, 2])
  })

  it('shows hidden rows and columns when asked, and stops at upTo rows', () => {
    const laid = laySheet(grid({ hiddenRows: [1] }), 3, 4, 300, true)
    expect(laid.cols).toEqual([0, 1, 2, 3])
    expect(laid.rows.map((r) => r.r)).toEqual([0, 1, 2])
    expect(laid.rows[2].cells[3].cell?.v).toBe('내부용')
    expect(laySheet(grid({ hiddenRows: [1] }), 3, 4, 300, false).rows.map((r) => r.r)).toEqual([0, 2])
    expect(laySheet(grid(), 3, 4, 2, false).rows).toHaveLength(2)
  })

  it('cuts a merge at the last row drawn', () => {
    const laid = laySheet(grid({ merges: [[0, 0, 5, 0]] }), 6, 4, 2, false)
    expect(laid.rows[0].cells[0].rowSpan).toBe(2)
    expect(laid.rows[1].cells.map((x) => x.c)).toEqual([1, 2])
  })
})

describe('sheet helpers', () => {
  it('names columns as Excel does', () => {
    expect([0, 25, 26, 27, 701, 702].map(column)).toEqual(['A', 'Z', 'AA', 'AB', 'ZZ', 'AAA'])
  })

  it('puts numbers on the right', () => {
    expect(['1,234', '-0.5', '12%', '.5'].every(looksNumeric)).toBe(true)
    expect(['A-1', '2026-12-04', ''].some(looksNumeric)).toBe(false)
  })
})

describe('pickPlanFile', () => {
  const f = (name: string) => new File(['x'], name)
  it('takes one PPT or Excel file, and only the 기획서 kind for its next 판', () => {
    expect(pickPlanFile([f('a.txt'), f('기획.xlsx')])).toMatchObject({ name: '기획.xlsx' })
    expect(pickPlanFile([f('a.pptx'), f('b.xlsx')])).toBe('파일은 한 번에 하나씩 올립니다.')
    expect(pickPlanFile([f('예전.xls')])).toContain('.xlsx로 저장')
    expect(pickPlanFile([f('b.xlsx')], 'PPTX')).toContain('엑셀은 새 기획서로')
    expect(pickPlanFile([f('a.pptx')], 'PPTX')).toMatchObject({ name: 'a.pptx' })
  })
})
