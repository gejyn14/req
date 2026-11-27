import { describe, expect, it } from 'vitest'
import { cellText, withChanges } from '../grid/cells'
import { ROW_NUM, type ColumnDef } from '../grid/columns'
import { gridContext, gridItem, GRID_COLS } from '../grid/testing'
import { computeRows, DEFAULT_VIEW } from '../grid/viewModel'
import type { ListRights } from '../permissions'
import type { ListChanges } from './api'
import { BLOCK_KIND_LABELS, CHANGE_CELLS, CHANGE_COLUMNS, CHANGE_MARK, CHANGED_ONLY, changeIndex, compareRights, MARK_LABELS, withChangeColumns } from './changes'
import fixture from './diffStates.json'

/** As the server writes it (req.baseline.BaselineDiffContractTest): 41 변경 (화면명, 메뉴 경로, 문서, 그림), 42 삭제, 43 추가. */
const CHANGES = fixture.changes as unknown as ListChanges
const ITEMS = [gridItem(40, { name: '그대로' }), gridItem(41, { name: '위탁계좌조회' }), gridItem(43, { name: '새 화면' })]
const OTHERS = [gridItem(42, { name: '지운 화면' })]

const colOf = (key: string) => CHANGE_COLUMNS.find((c) => c.key === key)!

describe('무엇이 바뀌었나', () => {
  it('names every mark and block kind the server writes', () => {
    expect(Object.keys(MARK_LABELS)).toEqual(fixture.marks)
    expect(Object.keys(BLOCK_KIND_LABELS)).toEqual(fixture.blockKinds)
  })

  it('marks each row, and names a changed row\'s cells by the list\'s labels, then 문서, 그림, its child rows and links', () => {
    const ctx = withChanges(gridContext(), changeIndex(CHANGES, GRID_COLS, '화면 IO 항목'))
    const text = (id: number, key: string) => cellText(colOf(key), [...ITEMS, ...OTHERS].find((i) => i.id === id)!, ctx)
    expect([40, 41, 42, 43].map((id) => text(id, CHANGE_MARK))).toEqual(['', '변경', '삭제', '추가'])
    expect(text(41, CHANGE_CELLS)).toBe('화면명, 메뉴 경로, 문서, 그림, 화면 IO 항목 2건, 연결 2건')
    expect(ctx.changes?.rows.get(44)).toEqual({ mark: 'CHANGED', keys: new Set(), text: '화면 IO 항목 1건' })
    expect(text(42, CHANGE_CELLS)).toBe('')
    expect(ctx.changes?.rows.get(41)?.keys).toEqual(new Set(['name', 'fields.menu_path']))
  })

  it('바뀐 행만 keeps the marked rows, a row only the other point has among them', () => {
    const ctx = withChanges(gridContext(), changeIndex(CHANGES, GRID_COLS))
    const rows = computeRows([...ITEMS, ...OTHERS], { ...DEFAULT_VIEW, filters: [CHANGED_ONLY] }, [...GRID_COLS, ...CHANGE_COLUMNS],
      { cells: ctx, bizId: null })
    expect(rows.map((r) => (r.kind === 'item' ? r.item.id : r.key))).toEqual([41, 43, 42])
  })

  it('puts the two columns first and frozen, and leaves the rows only the other point has read only', () => {
    const lead: ColumnDef = { key: ROW_NUM, label: '#', kind: 'core', readOnly: true, required: false, width: 56 }
    const shown = withChangeColumns({ columns: [lead, ...GRID_COLS.slice(0, 2)], frozen: 1 })
    expect(shown.columns.map((c) => c.key)).toEqual([ROW_NUM, CHANGE_MARK, CHANGE_CELLS, 'code', 'name'])
    expect(shown.frozen).toBe(3)

    const all: ListRights = { cell: () => true, create: () => true, remove: () => true, restore: () => true }
    const rights = compareRights(all, OTHERS)
    expect(rights.cell(OTHERS[0], 'name')).toBe(false)
    expect(rights.remove(OTHERS[0])).toBe(false)
    expect(rights.cell(ITEMS[1], 'name')).toBe(true)
    expect(rights.create(null)).toBe(true)
  })
})
