import { describe, expect, it } from 'vitest'
import { commentField, commentTarget, openOnCell, openOnRow } from './commentMarks'
import type { ColumnDef } from './columns'
import { gridItem } from './testing'

const col = (key: string, kind: ColumnDef['kind'] = 'core'): ColumnDef =>
  ({ key, label: key, kind, readOnly: false, required: false, width: 100 })

describe('comment marks', () => {
  const counts = new Map<number, Record<string, number>>([[1, { 'fields.content': 2, name: 1, _row: 1 }], [2, {}]])

  it('a cell shows its open threads; the row number, the row total', () => {
    expect(openOnCell(counts, 1, 'fields.content')).toBe(2)
    expect(openOnCell(counts, 1, 'code')).toBe(0)
    expect(openOnCell(counts, 9, 'name')).toBe(0)
    expect(openOnRow(counts, 1)).toBe(4)
    expect(openOnRow(counts, 2)).toBe(0)
    expect(openOnRow(counts, 9)).toBe(0)
  })

  it('only columns that are a cell of the item take a cell comment; the rest are the row', () => {
    for (const k of ['code', 'name', 'biz', 'system', 'owner', 'status']) expect(commentField(col(k))).toBe(k)
    expect(commentField(col('fields.content', 'field'))).toBe('fields.content')
    for (const c of [col('rowNum'), col('parent'), col('originLabel'), col('link:USES:out', 'link'), col('count:comments', 'count')]) {
      expect(commentField(c)).toBeNull()
    }
  })

  it('Shift+F2 targets the active cell; a whole-row selection or a row not saved yet', () => {
    const cols = [col('code'), col('name'), col('originLabel')]
    const rows = [gridItem(1), gridItem(-5)]
    expect(commentTarget({ anchor: { r: 0, c: 1 }, focus: { r: 0, c: 1 } }, rows, cols)).toEqual({ itemId: 1, field: 'name' })
    expect(commentTarget({ anchor: { r: 0, c: 2 }, focus: { r: 0, c: 2 } }, rows, cols)).toEqual({ itemId: 1, field: null })
    expect(commentTarget({ anchor: { r: 0, c: 0 }, focus: { r: 0, c: 2 } }, rows, cols)).toEqual({ itemId: 1, field: null })
    expect(commentTarget({ anchor: { r: 1, c: 0 }, focus: { r: 1, c: 0 } }, rows, cols)).toBe('unsaved')
    expect(commentTarget({ anchor: { r: 5, c: 0 }, focus: { r: 5, c: 0 } }, rows, cols)).toBeNull()
  })
})
