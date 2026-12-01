import { describe, expect, it } from 'vitest'
import { searchList, searchWords } from './listSearch'
import { GRID_COLS, gridContext, gridItem } from './testing'

describe('searchList', () => {
  const items = [gridItem(1, { name: '계좌 조회', fields: { menu_path: '조회' } }), gridItem(2, { name: '주문' }), gridItem(3, { name: '입금' })]
  const under = new Map([[2, ['계좌번호 확인', '수량']], [3, ['출금']]])

  it('keeps rows that hold every word in a shown cell, in any case', () => {
    const f = searchList(searchWords('  계좌   조회 '), items, GRID_COLS, gridContext(), null, (t: string) => t)
    expect([...f.ids]).toEqual([1])
    expect(searchList(searchWords('c3'), items, GRID_COLS, gridContext(), null, (t: string) => t).ids).toEqual(new Set([3]))
  })

  it('a row kept by a line under it shows just the lines that match', () => {
    const f = searchList(searchWords('계좌'), items, GRID_COLS, gridContext(), under, (t: string) => t)
    expect([...f.ids]).toEqual([1, 2])
    expect(f.under.get(2)).toEqual(['계좌번호 확인'])
    expect(f.under.has(1)).toBe(false)
  })
})
