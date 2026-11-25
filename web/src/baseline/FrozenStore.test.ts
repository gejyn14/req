import { describe, expect, it } from 'vitest'
import { cellText } from '../grid/cells'
import { GRID_COLS, gridItem } from '../grid/testing'
import { TEST_META } from '../panels/testing'
import { FROZEN_RIGHTS, frozenColumns, frozenContext, frozenStore } from './FrozenStore'

describe('FrozenStore', () => {
  it('refuses every write and holds the rows as copied', () => {
    const item = gridItem(7, { name: '계좌조회' })
    const store = frozenStore([item])
    expect(store.applyBatch({ edits: [{ itemId: 7, field: 'name', value: '바뀜' }] })).toBeNull()
    expect(store.applyBatch({ creates: [{ type: 'SCREEN', values: { name: '새 화면' } }] })).toBeNull()
    expect(store.applyBatch({ deletes: [7] })).toBeNull()
    expect(store.getSnapshot().byId.get(7)).toBe(item)
    expect(store.serverValue(7, 'name')).toBe('계좌조회')
  })

  it('no cell, row, delete or restore is allowed', () => {
    const item = gridItem(7)
    expect([FROZEN_RIGHTS.cell(item, 'name'), FROZEN_RIGHTS.create(3), FROZEN_RIGHTS.remove(item), FROZEN_RIGHTS.restore(item)])
      .toEqual([false, false, false, false])
  })

  it('columns are read only and leave out the counts a baseline does not hold', () => {
    const cols = frozenColumns([...GRID_COLS, { key: 'count:comments', label: '댓글', kind: 'count', readOnly: true, required: false, width: 60 }])
    expect(cols.map((c) => c.key)).toEqual(GRID_COLS.map((c) => c.key))
    expect(cols.every((c) => c.readOnly)).toBe(true)
  })

  it('cells read the names the baseline was taken with', () => {
    const ctx = frozenContext(TEST_META, 'DELIVERABLE', {
      names: { biz: { 3: '증거금' }, systems: { 2: 'WINGS' }, users: { 5: '김민준' } }, links: [], refs: [],
    })
    const item = gridItem(7, { bizId: 3, systemId: 2, ownerId: 5 })
    const text = (key: string) => cellText(GRID_COLS.find((c) => c.key === key)!, item, ctx)
    expect([text('biz'), text('system'), text('owner')]).toEqual(['증거금', 'WINGS', '김민준'])
  })
})
