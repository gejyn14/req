import { describe, expect, it } from 'vitest'
import type { ItemDto } from '../api/types'
import { fieldValue } from '../sync/fields'
import type { ColumnDef } from './columns'
import { autoFillEnd, fillTarget, nextInSeries, planFill } from './fillPlan'

function col(key: string, over: Partial<ColumnDef> = {}): ColumnDef {
  return { key, label: key, kind: key.startsWith('fields.') ? 'field' : 'core', fieldType: 'TEXT', readOnly: false, required: false, width: 100, ...over }
}

function item(id: number, over: Partial<ItemDto> = {}): ItemDto {
  return {
    id, type: 'SCREEN', code: `C${id}`, name: null, bizId: 3, systemId: null, origin: 'CURRENT', ownerId: null, ownerIds: [], status: null, parentId: null,
    sortKey: `a${id}`, fields: {}, version: 1, createdBy: 1, updatedBy: 1, updatedAt: '', ...over,
  }
}

// 0 code, 1 name, 2 구분 (read-only), 3 count NUMBER, 4 date DATE, 5 kind SELECT, 6 system (ids)
const COLS = [
  col('code'), col('name'), col('originLabel', { readOnly: true }), col('fields.count', { fieldType: 'NUMBER' }),
  col('fields.due', { fieldType: 'DATE' }), col('fields.kind', { fieldType: 'SELECT' }), col('system'),
]

describe('nextInSeries', () => {
  it('continues numbers in arithmetic progression and repeats a single number', () => {
    expect(nextInSeries([1, 2], 'NUMBER', 3)).toEqual([3, 4, 5])
    expect(nextInSeries([10, 7], 'NUMBER', 2)).toEqual([4, 1])
    expect(nextInSeries([0.1, 0.2], 'NUMBER', 2)).toEqual([0.3, 0.4])
    expect(nextInSeries([5], 'NUMBER', 2)).toEqual([5, 5])
    expect(nextInSeries([1, 2, 4], 'NUMBER', 4)).toEqual([1, 2, 4, 1]) // not a progression: repeated
  })

  it('steps dates by a day, or by the difference of two or more', () => {
    expect(nextInSeries(['2026-11-24'], 'DATE', 2)).toEqual(['2026-11-25', '2026-11-26'])
    expect(nextInSeries(['2026-11-01', '2026-11-08'], 'DATE', 1)).toEqual(['2026-11-15'])
    expect(nextInSeries(['2026-12-31'], 'DATE', 1)).toEqual(['2027-01-01'])
    expect(nextInSeries(['2026-11-01', '2026-11-03', '2026-11-04'], 'DATE', 1)).toEqual(['2026-11-01'])
  })

  it('steps the trailing number of a text, keeping its zero padding', () => {
    expect(nextInSeries(['AC0110'], 'TEXT', 2)).toEqual(['AC0111', 'AC0112'])
    expect(nextInSeries(['화면9'], 'TEXT', 1)).toEqual(['화면10'])
    expect(nextInSeries(['AC0999'], 'TEXT', 1)).toEqual(['AC1000'])
    expect(nextInSeries(['T-01', 'T-03'], 'TEXT', 2)).toEqual(['T-05', 'T-07'])
  })

  it('repeats everything else in order', () => {
    expect(nextInSeries(['조회'], 'SELECT', 2)).toEqual(['조회', '조회'])
    expect(nextInSeries(['a', 'b'], 'TEXT', 3)).toEqual(['a', 'b', 'a'])
    expect(nextInSeries([true], 'BOOLEAN', 2)).toEqual([true, true])
    expect(nextInSeries([4, 5], 'USER', 2)).toEqual([4, 5])
    expect(nextInSeries(['a1', 'b2'], 'TEXT', 2)).toEqual(['a1', 'b2'])
    expect(nextInSeries([null], 'TEXT', 2)).toEqual([null, null])
  })
})

describe('planFill', () => {
  const rows = [
    item(1, { code: 'AC0110', name: '화면9', fields: { count: 1, due: '2026-11-24', kind: '조회' }, systemId: 4 }),
    item(2, { fields: { count: 2 }, systemId: 5 }),
    item(3),
    item(4),
  ]

  it('fills down each column on its own, series or copy', () => {
    const edits = planFill({ r1: 0, r2: 0, c1: 0, c2: 6 }, { r1: 1, r2: 2, c1: 0, c2: 6 }, COLS, rows, { copyOnly: false })
    expect(edits).toEqual([
      { itemId: 2, field: 'code', value: 'AC0111' }, { itemId: 3, field: 'code', value: 'AC0112' },
      { itemId: 2, field: 'name', value: '화면10' }, { itemId: 3, field: 'name', value: '화면11' },
      { itemId: 2, field: 'fields.count', value: 1 }, { itemId: 3, field: 'fields.count', value: 1 },
      { itemId: 2, field: 'fields.due', value: '2026-11-25' }, { itemId: 3, field: 'fields.due', value: '2026-11-26' },
      { itemId: 2, field: 'fields.kind', value: '조회' }, { itemId: 3, field: 'fields.kind', value: '조회' },
      { itemId: 2, field: 'system', value: 4 }, { itemId: 3, field: 'system', value: 4 },
    ])
  })

  it('a two-number run continues, and an id column never counts up', () => {
    const edits = planFill({ r1: 0, r2: 1, c1: 3, c2: 6 }, { r1: 2, r2: 3, c1: 3, c2: 6 }, COLS, rows, { copyOnly: false })
    expect(edits.filter((e) => e.field === 'fields.count').map((e) => e.value)).toEqual([3, 4])
    expect(edits.filter((e) => e.field === 'system').map((e) => e.value)).toEqual([4, 5])
  })

  it('copyOnly repeats a numeric series', () => {
    const edits = planFill({ r1: 0, r2: 1, c1: 3, c2: 3 }, { r1: 2, r2: 3, c1: 3, c2: 3 }, COLS, rows, { copyOnly: true })
    expect(edits).toEqual([{ itemId: 3, field: 'fields.count', value: 1 }, { itemId: 4, field: 'fields.count', value: 2 }])
  })

  it('skips read-only columns and stops at the last row', () => {
    const edits = planFill({ r1: 0, r2: 0, c1: 1, c2: 2 }, { r1: 1, r2: 9, c1: 1, c2: 2 }, COLS, rows, { copyOnly: false })
    expect(edits.map((e) => [e.itemId, e.field, e.value])).toEqual([[2, 'name', '화면10'], [3, 'name', '화면11'], [4, 'name', '화면12']])
  })

  it('fills up with the series running upward', () => {
    const up = [item(1), item(2), item(3, { fields: { count: 5 } }), item(4, { fields: { count: 6 } })]
    const edits = planFill({ r1: 2, r2: 3, c1: 3, c2: 3 }, { r1: 0, r2: 1, c1: 3, c2: 3 }, COLS, up, { copyOnly: false })
    expect(edits).toEqual([{ itemId: 2, field: 'fields.count', value: 4 }, { itemId: 1, field: 'fields.count', value: 3 }])
  })

  it('fills right across a row, skipping read-only cells', () => {
    const edits = planFill({ r1: 0, r2: 0, c1: 0, c2: 0 }, { r1: 0, r2: 0, c1: 1, c2: 3 }, COLS, [item(1, { code: 'X7' })], { copyOnly: false })
    expect(edits).toEqual([{ itemId: 1, field: 'name', value: 'X8' }, { itemId: 1, field: 'fields.count', value: 'X10' }])
  })

  describe('sideways across kinds of column', () => {
    // 0 업무, 1 현행 시스템, 2 구분 (read-only), 3 담당자, 4 a, 5 b, 6 c (NUMBER), 7 검토자 (USER)
    const SIDE = [
      col('biz', { fieldType: 'SELECT' }), col('system'), col('originLabel', { readOnly: true }), col('owner', { fieldType: 'USER' }),
      col('fields.a', { fieldType: 'NUMBER' }), col('fields.b', { fieldType: 'NUMBER' }), col('fields.c', { fieldType: 'NUMBER' }),
      col('fields.reviewer', { fieldType: 'USER' }),
    ]
    const NAMES: Record<string, Record<number, string>> = { biz: { 3: '증거금' }, system: { 2: 'WINGS+' }, owner: { 5: '김민준' }, 'fields.reviewer': { 5: '김민준' } }
    const shown = (it: ItemDto, c: ColumnDef) => {
      const v = fieldValue(it, c.key)
      return v == null ? '' : NAMES[c.key]?.[v as number] ?? String(v)
    }
    const right = (c1: number, c2: number, t2: number, row: ItemDto) =>
      planFill({ r1: 0, r2: 0, c1, c2 }, { r1: 0, r2: 0, c1: c2 + 1, c2: t2 }, SIDE, [row], { copyOnly: false, text: shown })

    it('업무 into 현행 시스템 sends the 업무 as shown, never its id as a system id', () => {
      expect(right(0, 0, 1, item(1, { bizId: 3 }))).toEqual([{ itemId: 1, field: 'system', value: '증거금' }])
    })

    it('현행 시스템 across 구분 into 담당자 sends the system name, never its id as a user id', () => {
      expect(right(1, 1, 3, item(1, { systemId: 2 }))).toEqual([{ itemId: 1, field: 'owner', value: 'WINGS+' }])
    })

    it('a number run counts on in number columns and reaches an id column only as text', () => {
      expect(right(4, 5, 7, item(1, { fields: { a: 1, b: 2 } }))).toEqual([
        { itemId: 1, field: 'fields.c', value: 3 }, { itemId: 1, field: 'fields.reviewer', value: '4' },
      ])
    })

    it('담당자, a list of users, goes as the names it shows, a single-user column included', () => {
      expect(right(3, 3, 7, item(1, { ownerIds: [5] }))).toEqual([
        { itemId: 1, field: 'fields.a', value: '김민준' }, { itemId: 1, field: 'fields.b', value: '김민준' },
        { itemId: 1, field: 'fields.c', value: '김민준' }, { itemId: 1, field: 'fields.reviewer', value: '김민준' },
      ])
    })
  })

  it('leaves cells that already hold the value out', () => {
    const same = [item(1, { name: 'a' }), item(2, { name: 'a' }), item(3, { name: 'b' })]
    const edits = planFill({ r1: 0, r2: 0, c1: 1, c2: 1 }, { r1: 1, r2: 2, c1: 1, c2: 1 }, COLS, same, { copyOnly: true })
    expect(edits).toEqual([{ itemId: 3, field: 'name', value: 'a' }])
  })

  describe('a rich text body', () => {
    // 0 name, 1 body (RICH_TEXT), 2 note (RICH_TEXT)
    const RICH = [col('name'), col('fields.body', { fieldType: 'RICH_TEXT' }), col('fields.note', { fieldType: 'RICH_TEXT' })]
    const body = { doc: { type: 'doc', content: [{ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: '증거금 9' }] }] }, text: '증거금 9' }
    const shown = (it: ItemDto, c: ColumnDef) => {
      const v = fieldValue(it, c.key)
      return v == null ? '' : typeof v === 'object' ? (v as { text: string }).text : String(v)
    }

    it('fills down as it is, headings and all, and leaves a cell holding the same body out', () => {
      const rows = [item(1, { fields: { body } }), item(2, { fields: { body: structuredClone(body) } }), item(3)]
      expect(planFill({ r1: 0, r2: 0, c1: 1, c2: 1 }, { r1: 1, r2: 2, c1: 1, c2: 1 }, RICH, rows, { copyOnly: false, text: shown }))
        .toEqual([{ itemId: 3, field: 'fields.body', value: body }])
    })

    it('goes sideways into a text column as its text, never counting up, and into another body as it is', () => {
      const row = item(1, { fields: { body } })
      expect(planFill({ r1: 0, r2: 0, c1: 1, c2: 1 }, { r1: 0, r2: 0, c1: 0, c2: 0 }, RICH, [row], { copyOnly: false, text: shown }))
        .toEqual([{ itemId: 1, field: 'name', value: '증거금 9' }])
      expect(planFill({ r1: 0, r2: 0, c1: 1, c2: 1 }, { r1: 0, r2: 0, c1: 2, c2: 2 }, RICH, [row], { copyOnly: false, text: shown }))
        .toEqual([{ itemId: 1, field: 'fields.note', value: body }])
    })
  })
})

describe('fill handle geometry', () => {
  const src = { r1: 2, r2: 3, c1: 1, c2: 2 }
  const bounds = { rows: 10, cols: 5 }

  it('extends the source toward the pointer along the farther axis', () => {
    expect(fillTarget(src, { r: 6, c: 2 }, bounds)).toEqual({ r1: 4, r2: 6, c1: 1, c2: 2 })
    expect(fillTarget(src, { r: 0, c: 1 }, bounds)).toEqual({ r1: 0, r2: 1, c1: 1, c2: 2 })
    expect(fillTarget(src, { r: 3, c: 4 }, bounds)).toEqual({ r1: 2, r2: 3, c1: 3, c2: 4 })
    expect(fillTarget(src, { r: 2, c: 0 }, bounds)).toEqual({ r1: 2, r2: 3, c1: 0, c2: 0 })
    expect(fillTarget(src, { r: 5, c: 4 }, bounds)).toEqual({ r1: 4, r2: 5, c1: 1, c2: 2 }) // a tie goes down
    expect(fillTarget(src, { r: 3, c: 2 }, bounds)).toBeNull()
  })

  it('a double-click fills to the end of the block in the column to the left, else the right', () => {
    const filled = new Set(['0:0', '1:0', '2:0', '3:0', '0:2', '1:2'])
    const isFilled = (r: number, c: number) => filled.has(`${r}:${c}`)
    expect(autoFillEnd({ r1: 0, r2: 0, c1: 1, c2: 1 }, 6, isFilled)).toBe(3)
    expect(autoFillEnd({ r1: 0, r2: 0, c1: 0, c2: 0 }, 6, (r, c) => c === 1 && r < 5)).toBe(4)
    expect(autoFillEnd({ r1: 3, r2: 3, c1: 1, c2: 1 }, 6, isFilled)).toBe(3)
  })
})
