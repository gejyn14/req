import { describe, expect, it } from 'vitest'
import type { ColumnDef } from './columns'
import { findMatches, findScope, matchIndex, nextMatch, planReplace, type FindOptions } from './findReplace'
import { GRID_COLS, gridContext, gridItem } from './testing'

const ctx = gridContext()
const opts = (over: Partial<FindOptions> = {}): FindOptions => ({ matchCase: false, wholeCell: false, scope: null, ctx, ...over })
const field = (key: string, over: Partial<ColumnDef>): ColumnDef =>
  ({ key, label: key, kind: 'field', fieldType: 'TEXT', readOnly: false, required: false, width: 100, ...over })

describe('findMatches', () => {
  const rows = [
    gridItem(1, { name: '회계전표 조회', fields: { menu_path: '전표 > 조회' } }),
    gridItem(2, { name: 'JOURNAL 전표' }),
    gridItem(3, { name: '전표 출력' }),
  ]

  it('finds Hangul substrings case-insensitively within the selection only', () => {
    // GRID_COLS: 1 = name, 7 = menu_path.
    expect(findMatches(rows, GRID_COLS, '전표', opts())).toEqual([{ r: 0, c: 1 }, { r: 0, c: 7 }, { r: 1, c: 1 }, { r: 2, c: 1 }])
    const scope = findScope({ r1: 0, r2: 1, c1: 1, c2: 1 }, rows, GRID_COLS)
    expect(findMatches(rows, GRID_COLS, '전표', opts({ scope }))).toEqual([{ r: 0, c: 1 }, { r: 1, c: 1 }])
    expect(findMatches(rows, GRID_COLS, 'journal', opts())).toEqual([{ r: 1, c: 1 }])
    expect(findMatches(rows, GRID_COLS, 'journal', opts({ matchCase: true }))).toEqual([])
    expect(findMatches(rows, GRID_COLS, '', opts())).toEqual([])
    // What the cell shows: 담당자 by name, 업무 by its name.
    const shown = [gridItem(1, { ownerId: 5, bizId: 3 })]
    expect(findMatches(shown, GRID_COLS, '김민', opts())).toEqual([{ r: 0, c: 5 }])
    expect(findMatches(shown, GRID_COLS, '증거금', opts())).toEqual([{ r: 0, c: 2 }])
  })

  it('a scope is the cells it was made of, by item and column, wherever those rows are now', () => {
    const scope = findScope({ r1: 0, r2: 1, c1: 1, c2: 1 }, rows, GRID_COLS)
    // Rows 1 and 2 left the view (a replace made them fail its filter): row 3 is not in the scope for taking their place.
    expect(findMatches([rows[2]], GRID_COLS, '전표', opts({ scope }))).toEqual([])
    // Sorted the other way, the same cells are found where they are now.
    expect(findMatches([rows[2], rows[1], rows[0]], GRID_COLS, '전표', opts({ scope }))).toEqual([{ r: 1, c: 1 }, { r: 2, c: 1 }])
  })

  it('whole-cell match', () => {
    const list = [gridItem(1, { name: '전표' }), gridItem(2, { name: '전표 조회' }), gridItem(3, { name: 'Ab' })]
    expect(findMatches(list, GRID_COLS, '전표', opts({ wholeCell: true }))).toEqual([{ r: 0, c: 1 }])
    expect(findMatches(list, GRID_COLS, 'ab', opts({ wholeCell: true }))).toEqual([{ r: 2, c: 1 }])
    expect(findMatches(list, GRID_COLS, 'ab', opts({ wholeCell: true, matchCase: true }))).toEqual([])
    expect(findMatches(list, GRID_COLS, '(전표', opts())).toEqual([]) // the query is text, not a pattern
  })

  it('next and previous wrap around from the active cell', () => {
    const m = [{ r: 0, c: 1 }, { r: 2, c: 0 }, { r: 2, c: 3 }]
    expect(nextMatch(m, { r: 0, c: 0 }, 1)).toBe(0)
    expect(nextMatch(m, { r: 0, c: 1 }, 1)).toBe(1)
    expect(nextMatch(m, { r: 2, c: 3 }, 1)).toBe(0)
    expect(nextMatch(m, { r: 2, c: 0 }, -1)).toBe(0)
    expect(nextMatch(m, { r: 0, c: 0 }, -1)).toBe(2)
    expect(nextMatch([], { r: 0, c: 0 }, 1)).toBe(-1)
    expect(matchIndex(m, { r: 2, c: 0 })).toBe(1)
    expect(matchIndex(m, { r: 1, c: 0 })).toBe(-1)
  })
})

describe('planReplace', () => {
  it('planReplace touches only code/name/TEXT/LONG_TEXT and skips read-only cells', () => {
    const cols: ColumnDef[] = [
      ...GRID_COLS, // code, name, biz, system, 구분 (read-only), owner, status, menu_path (TEXT), functions (MULTI_SELECT)
      field('fields.memo', { fieldType: 'LONG_TEXT' }),
      field('fields.locked', { readOnly: true }),
      field('fields.kind', { fieldType: 'SELECT', choices: ['전표', '원장'] }),
      { key: 'link:USES:out', label: '사용', kind: 'link', readOnly: true, required: false, width: 100 },
    ]
    const rows = [gridItem(1, {
      code: 'AC전표01', name: '전표 조회', status: '전표', fields: { menu_path: '회계 > 전표', functions: ['전표'], memo: '전표\n전표', locked: '전표', kind: '전표' },
    })]
    const all = findMatches(rows, cols, '전표', opts())
    expect(all.map((m) => cols[m.c].key)).toEqual(['code', 'name', 'status', 'fields.menu_path', 'fields.functions', 'fields.memo', 'fields.locked', 'fields.kind'])
    expect(planReplace(all, rows, cols, '전표', '회계전표', opts())).toEqual([
      { itemId: 1, field: 'code', value: 'AC회계전표01' },
      { itemId: 1, field: 'name', value: '회계전표 조회' },
      { itemId: 1, field: 'fields.menu_path', value: '회계 > 회계전표' },
      { itemId: 1, field: 'fields.memo', value: '회계전표\n회계전표' },
    ])
  })

  it('replaces every occurrence ignoring case, the whole cell with 칸 전체 일치, and skips cells it would not change', () => {
    const rows = [gridItem(1, { name: 'Ab ab AB' }), gridItem(2, { name: 'ab' }), gridItem(3, { name: 'xy' })]
    const m = findMatches(rows, GRID_COLS, 'ab', opts())
    expect(planReplace(m, rows, GRID_COLS, 'ab', '$&', opts())).toEqual([
      { itemId: 1, field: 'name', value: '$& $& $&' }, { itemId: 2, field: 'name', value: '$&' },
    ])
    expect(planReplace(m, rows, GRID_COLS, 'ab', 'ab', opts({ matchCase: true }))).toEqual([])
    const whole = findMatches(rows, GRID_COLS, 'AB', opts({ wholeCell: true }))
    expect(planReplace(whole, rows, GRID_COLS, 'AB', '전표', opts({ wholeCell: true }))).toEqual([{ itemId: 2, field: 'name', value: '전표' }])
  })

  describe('a rich text body', () => {
    const cols: ColumnDef[] = [...GRID_COLS, field('fields.content', { fieldType: 'RICH_TEXT' })]
    const c = cols.length - 1
    const text = (t: string, marks?: { type: string }[]) => (marks ? { type: 'text', text: t, marks } : { type: 'text', text: t })
    const doc = (...content: unknown[]) => ({ type: 'doc', content })
    const image = { type: 'image', attrs: { src: 'attachment:7' } }

    it('is found by its text and replaced inside it, keeping marks, headings and images', () => {
      const body = doc({ type: 'heading', attrs: { level: 2 }, content: [text('전표 '), text('전표', [{ type: 'bold' }])] }, image)
      const rows = [gridItem(1, { fields: { content: { doc: body, text: '전표 전표' } } })]
      const m = findMatches(rows, cols, '전표', opts())
      expect(m).toContainEqual({ r: 0, c })
      const after = doc({ type: 'heading', attrs: { level: 2 }, content: [text('회계전표 '), text('회계전표', [{ type: 'bold' }])] }, image)
      expect(planReplace(m, rows, cols, '전표', '회계전표', opts())).toEqual([
        { itemId: 1, field: 'fields.content', value: { doc: after, text: '회계전표 회계전표' } },
      ])
    })

    it('with 칸 전체 일치 the whole body becomes the replacement', () => {
      const rows = [gridItem(1, { fields: { content: { doc: doc({ type: 'paragraph', content: [text('전'), text('표', [{ type: 'italic' }])] }), text: '전표' } } })]
      const m = findMatches(rows, cols, '전표', opts({ wholeCell: true }))
      expect(planReplace(m, rows, cols, '전표', '원장', opts({ wholeCell: true }))).toEqual([{ itemId: 1, field: 'fields.content', value: '원장' }])
    })

    it('a match split across two differently marked pieces is left as it is', () => {
      const rows = [gridItem(1, { fields: { content: { doc: doc({ type: 'paragraph', content: [text('전'), text('표', [{ type: 'bold' }])] }), text: '전표' } } })]
      const m = findMatches(rows, cols, '전표', opts())
      expect(m).toEqual([{ r: 0, c }])
      expect(planReplace(m, rows, cols, '전표', '원장', opts())).toEqual([])
    })
  })
})
