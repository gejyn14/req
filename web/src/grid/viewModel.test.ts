import { describe, expect, it } from 'vitest'
import type { ItemDto } from '../api/types'
import { withAnalysis, withAttachments, withComments, withImpact } from './cells'
import type { CommentCounts } from './commentMarks'
import { ROW_NUM, type ColumnDef } from './columns'
import { GRID_COLS, gridContext, gridItem } from './testing'
import {
  applyView, computeRows, createRowsMemo, DEFAULT_VIEW, moveColumn, normalizeView, requiredFirst, resizeColumn, setFilter, setHidden, splitRows,
  toggleSort, type Filter, type Row, type ViewState,
} from './viewModel'

const extra = (key: string, fieldType: ColumnDef['fieldType']): ColumnDef =>
  ({ key, label: key, kind: 'field', fieldType, readOnly: false, required: false, width: 100 })
const COLS: ColumnDef[] = [...GRID_COLS, extra('fields.amount', 'NUMBER'), extra('fields.due', 'DATE')]
const ctx = { cells: gridContext(), bizId: null }

const view = (over: Partial<ViewState> = {}): ViewState => ({ ...DEFAULT_VIEW, ...over })
const items = (rows: Row[]) => rows.filter((r) => r.kind === 'item').map((r) => (r as { item: ItemDto }).item)
const names = (rows: Row[]) => items(rows).map((i) => i.name)
const sorted = (list: ItemDto[], key: string, dir: 'asc' | 'desc' = 'asc') => computeRows(list, view({ sort: [{ key, dir }] }), COLS, ctx)
const filtered = (list: ItemDto[], ...filters: Filter[]) => computeRows(list, view({ filters }), COLS, ctx)

describe('computeRows', () => {
  it('sorts Korean names in 가나다 order and codes numerically', () => {
    expect(names(sorted(['다', '가', '나'].map((name, i) => gridItem(i + 1, { name })), 'name'))).toEqual(['가', '나', '다'])
    expect(names(sorted(['화면10', '화면2'].map((name, i) => gridItem(i + 1, { name })), 'name'))).toEqual(['화면2', '화면10'])
    const codes = items(sorted(['AC0210', 'AC0110'].map((code, i) => gridItem(i + 1, { code })), 'code')).map((i) => i.code)
    expect(codes).toEqual(['AC0110', 'AC0210'])
    // Korean collation puts Hangul before Latin; case is ignored.
    expect(names(sorted(['나', 'b', 'A', '가'].map((name, i) => gridItem(i + 1, { name })), 'name', 'desc'))).toEqual(['b', 'A', '나', '가'])
  })

  it('contains filter is case-insensitive and matches Hangul substrings', () => {
    const list = ['회계전표 조회', 'Journal Entry', '증거금 산출'].map((name, i) => gridItem(i + 1, { name }))
    expect(names(filtered(list, { key: 'name', op: 'contains', value: '전표' }))).toEqual(['회계전표 조회'])
    expect(names(filtered(list, { key: 'name', op: 'contains', value: 'jOURNAL' }))).toEqual(['Journal Entry'])
    expect(names(filtered(list, { key: 'name', op: 'contains', value: '' }))).toEqual(['회계전표 조회', 'Journal Entry', '증거금 산출'])
    // Display text: the 담당자 column filters on the name it shows, not the id.
    const owned = [gridItem(1, { ownerId: 5 }), gridItem(2, { ownerId: 6 })]
    expect(items(filtered(owned, { key: 'owner', op: 'contains', value: '민준' })).map((i) => i.id)).toEqual([1])
  })

  it('groups by status with counts', () => {
    const list = [
      gridItem(1, { status: '검토중' }), gridItem(2, { status: '작성중' }), gridItem(3, { status: null }), gridItem(4, { status: '작성중' }),
    ]
    const rows = computeRows(list, view({ groupBy: 'status' }), COLS, ctx)
    expect(rows.map((r) => (r.kind === 'group' ? `${r.label}:${r.count}` : r.item.id))).toEqual(['작성중:2', 2, 4, '검토중:1', 1, '(빈 값):1', 3])
    const { items: shown, groups } = splitRows(rows)
    expect(shown.map((i) => i.id)).toEqual([2, 4, 1, 3])
    expect(groups.map((g) => [g.label, g.at, g.count])).toEqual([['작성중', 0, 2], ['검토중', 2, 1], ['(빈 값)', 3, 1]])
    // Grouped by 업무, the group without one reads 업무 없음.
    const byBiz = computeRows([gridItem(1, { bizId: 3 }), gridItem(2)], view({ groupBy: 'biz' }), COLS, ctx)
    expect(byBiz.filter((r) => r.kind === 'group').map((r) => (r as { label: string }).label)).toEqual(['증거금', '(업무 없음)'])
  })

  it('empty values sort last in both directions', () => {
    const list = [gridItem(1, { name: 'b' }), gridItem(2, { name: null }), gridItem(3, { name: 'a' }), gridItem(4, { name: '' })]
    expect(items(sorted(list, 'name')).map((i) => i.id)).toEqual([3, 1, 2, 4])
    expect(items(sorted(list, 'name', 'desc')).map((i) => i.id)).toEqual([1, 3, 2, 4])
  })

  it('numbers and dates compare by value; a second key breaks ties', () => {
    const list = [9, 10, 100, 2].map((amount, i) => gridItem(i + 1, { fields: { amount } }))
    expect(items(sorted(list, 'fields.amount')).map((i) => i.fields.amount)).toEqual([2, 9, 10, 100])
    const dates = ['2026-11-24', '2025-12-01', '2026-01-05'].map((due, i) => gridItem(i + 1, { fields: { due } }))
    expect(items(sorted(dates, 'fields.due', 'desc')).map((i) => i.fields.due)).toEqual(['2026-11-24', '2026-01-05', '2025-12-01'])
    const two = [gridItem(1, { status: '검토중', name: 'b' }), gridItem(2, { status: '작성중', name: 'z' }), gridItem(3, { status: '검토중', name: 'a' })]
    const rows = computeRows(two, view({ sort: [{ key: 'status', dir: 'asc' }, { key: 'name', dir: 'desc' }] }), COLS, ctx)
    expect(items(rows).map((i) => i.id)).toEqual([2, 1, 3]) // status in its choice order, then name descending
    expect(items(filtered(list, { key: 'fields.amount', op: 'between', value: [5, 50] })).map((i) => i.id)).toEqual([1, 2])
    expect(items(filtered(list, { key: 'fields.amount', op: 'gt', value: '9' })).map((i) => i.id)).toEqual([2, 3])
    expect(items(filtered(dates, { key: 'fields.due', op: 'lt', value: '2026-01-05' })).map((i) => i.id)).toEqual([2])
  })

  it('an 업무 chosen in the tree shows its rows and those of the 업무 under it; several chosen show each', () => {
    const tree = [
      { id: 3, code: 'MG', name: '증거금', active: true, parentId: null },
      { id: 5, code: 'MG-01', name: '통합증거금', active: true, parentId: 3 },
      { id: 6, code: 'MG-01-01', name: '증거금 산출', active: true, parentId: 5 },
      { id: 4, code: 'FD', name: '자금', active: true, parentId: null },
    ]
    const cells = { ...ctx.cells, bizList: tree }
    const list = [gridItem(1, { bizId: 3 }), gridItem(2, { bizId: 6 }), gridItem(3, { bizId: 4 }), gridItem(4, { bizId: 5 })]
    expect(items(computeRows(list, DEFAULT_VIEW, COLS, { cells, bizId: 3 })).map((i) => i.id)).toEqual([1, 2, 4])
    expect(items(computeRows(list, DEFAULT_VIEW, COLS, { cells, bizId: 5 })).map((i) => i.id)).toEqual([2, 4])
    expect(items(computeRows(list, DEFAULT_VIEW, COLS, { cells, bizId: null, bizIn: [5, 4] })).map((i) => i.id)).toEqual([2, 3, 4])
  })

  it('the selected 업무 adds an implicit filter; 업무 없음 finds the items without one', () => {
    const list = [gridItem(1, { bizId: 3 }), gridItem(2, { bizId: null }), gridItem(3, { bizId: 4 })]
    expect(items(computeRows(list, DEFAULT_VIEW, COLS, { ...ctx, bizId: 3 })).map((i) => i.id)).toEqual([1])
    expect(items(filtered(list, { key: 'biz', op: 'empty' })).map((i) => i.id)).toEqual([2])
    expect(items(filtered(list, { key: 'biz', op: 'in', value: [null, 4] })).map((i) => i.id)).toEqual([2, 3])
    expect(items(filtered(list, { key: 'biz', op: 'notEmpty' })).map((i) => i.id)).toEqual([1, 3])
    const tagged = [gridItem(1, { fields: { functions: ['조회', '등록'] } }), gridItem(2, { fields: { functions: ['등록'] } }), gridItem(3)]
    expect(items(filtered(tagged, { key: 'fields.functions', op: 'in', value: ['조회'] })).map((i) => i.id)).toEqual([1])
    expect(items(filtered(tagged, { key: 'name', op: 'neq', value: 'x' })).map((i) => i.id)).toEqual([1, 2, 3])
    // A filter on a column the list does not have (another 업무's field) is ignored.
    expect(items(filtered(tagged, { key: 'fields.gone', op: 'notEmpty' }))).toHaveLength(3)
  })

  it('내 것만 keeps the rows the user owns or created; a row created here stays though another owns it', () => {
    const list = [
      gridItem(1, { ownerId: 8, createdBy: 1 }), gridItem(2, { ownerId: 5, createdBy: 8 }), gridItem(3, { ownerId: 5, createdBy: 5 }),
      gridItem(4, { ownerId: null, createdBy: 5 }),
    ]
    const ids = (c: typeof ctx & { mine?: number | null; pinned?: Map<number, number | null> }) =>
      items(computeRows(list, DEFAULT_VIEW, COLS, c)).map((i) => i.id)
    expect(ids({ ...ctx, mine: 8 })).toEqual([1, 2])
    expect(ids({ ...ctx, mine: 8, pinned: new Map([[3, null]]) })).toEqual([1, 2, 3])
    expect(ids({ ...ctx, mine: null })).toEqual([1, 2, 3, 4])
  })

  it("a 현황 count's list keeps only its rows, with the rest of the view; a row created here stays; the memo plans again when it changes", () => {
    const list = [gridItem(1, { name: 'b' }), gridItem(2, { name: 'a' }), gridItem(3, { name: 'c' }), gridItem(-1)]
    const ids = (rows: Row[]) => items(rows).map((i) => i.id)
    const sortedByName = view({ sort: [{ key: 'name', dir: 'asc' }] })
    expect(ids(computeRows(list, sortedByName, COLS, { ...ctx, only: new Set([1, 2]) }))).toEqual([2, 1])
    expect(ids(computeRows(list, DEFAULT_VIEW, COLS, { ...ctx, only: new Set([3]), pinned: new Map([[-1, 3]]) }))).toEqual([3, -1])
    const memo = createRowsMemo()
    expect(ids(memo(list, DEFAULT_VIEW, COLS, { ...ctx, only: new Set([1]) }))).toEqual([1])
    expect(ids(memo(list, DEFAULT_VIEW, COLS, { ...ctx, only: new Set([2, 3]) }))).toEqual([2, 3])
    expect(ids(memo(list, DEFAULT_VIEW, COLS, ctx))).toEqual([1, 2, 3, -1])
  })

  it("one parent's rows: a row put under it later shows, the memo plans again when a row's parent changes", () => {
    const list = [gridItem(1, { parentId: 5 }), gridItem(2, { parentId: 6 }), gridItem(3, { parentId: 5 })]
    const ids = (rows: Row[]) => items(rows).map((i) => i.id)
    expect(ids(computeRows(list, DEFAULT_VIEW, COLS, { ...ctx, parent: 5 }))).toEqual([1, 3])
    const memo = createRowsMemo()
    expect(ids(memo(list, DEFAULT_VIEW, COLS, { ...ctx, parent: 5 }))).toEqual([1, 3])
    expect(ids(memo([list[0], gridItem(2, { parentId: 5 }), list[2]], DEFAULT_VIEW, COLS, { ...ctx, parent: 5 }))).toEqual([1, 2, 3])
    expect(ids(memo(list, DEFAULT_VIEW, COLS, { ...ctx, parent: 6 }))).toEqual([2])
    expect(ids(memo(list, DEFAULT_VIEW, COLS, ctx))).toEqual([1, 2, 3])
  })

  it('filters and sorts 20,000 rows in under 200ms', () => {
    const syllables = '가나다라마바사아자차카타파하전표회계증거금화면'
    const list: ItemDto[] = Array.from({ length: 20_000 }, (_, i) => gridItem(i + 1, {
      code: `AC${String((i * 7919) % 10_000).padStart(4, '0')}`,
      name: Array.from({ length: 6 }, (_, k) => syllables[(i * 31 + k * 17) % syllables.length]).join('') + (i % 97),
      status: ['작성중', '검토중', '작성완료'][i % 3],
      ownerId: i % 2 ? 5 : 6,
    }))
    const v = view({ filters: [{ key: 'name', op: 'contains', value: '가' }], sort: [{ key: 'status', dir: 'asc' }, { key: 'name', dir: 'desc' }] })
    const t0 = performance.now()
    const rows = computeRows(list, v, COLS, ctx)
    const ms = performance.now() - t0
    expect(rows.length).toBeGreaterThan(1000)
    expect(ms).toBeLessThan(200)
  })
})

describe('rows this client created (pinned)', () => {
  const contains = (value: string): Filter => ({ key: 'name', op: 'contains', value })
  const ids = (rows: Row[]) => rows.map((r) => (r.kind === 'item' ? r.item.id : `[${r.label} ${r.count}]`))
  // List order: the store puts a created row right after the row it was created after.
  const list = [gridItem(1, { name: '전표 c' }), gridItem(-100, { name: null }), gridItem(2, { name: '전표 a' }), gridItem(3, { name: '기타' })]

  it('pass the filters they fail and, sorted, sit right after the row they were created after', () => {
    const pinned = new Map([[-100, 1]])
    const v = view({ filters: [contains('전표')], sort: [{ key: 'name', dir: 'asc' }] })
    expect(ids(computeRows(list, v, COLS, { ...ctx, pinned }))).toEqual([2, 1, -100])
    // Not pinned (or the pins gone with a changed view): the filter holds and the sort places it.
    expect(ids(computeRows(list, v, COLS, ctx))).toEqual([2, 1])
    expect(ids(computeRows(list, view({ filters: [contains('a')] }), COLS, { ...ctx, pinned: new Map() }))).toEqual([2])
  })

  it('unsorted keep their place in the list, so a row drag still moves them', () => {
    const moved = [list[0], list[2], list[1], list[3]]
    expect(ids(computeRows(moved, view({ filters: [contains('전표')] }), COLS, { ...ctx, pinned: new Map([[-100, 1]]) }))).toEqual([1, 2, -100])
  })

  it('grouped go into the group of the row they were created after, counted there', () => {
    const g = [gridItem(1, { name: 'x', status: '검토중' }), gridItem(-100), gridItem(2, { name: 'y', status: '작성중' })]
    expect(ids(computeRows(g, view({ groupBy: 'status' }), COLS, { ...ctx, pinned: new Map([[-100, 1]]) })))
      .toEqual(['[작성중 1]', 2, '[검토중 2]', 1, -100])
  })

  it('chained creates keep their order; after nothing they come first, after a row no longer shown last', () => {
    const l = [gridItem(-3), gridItem(1, { name: 'b' }), gridItem(-1), gridItem(-2), gridItem(2, { name: 'a' }), gridItem(-4)]
    const pinned = new Map<number, number | null>([[-1, 1], [-2, -1], [-3, null], [-4, 99]])
    expect(ids(computeRows(l, view({ sort: [{ key: 'name', dir: 'asc' }] }), COLS, { ...ctx, pinned }))).toEqual([-3, 2, 1, -1, -2, -4])
  })

  it('the memo sorts again when the pins change', () => {
    const memo = createRowsMemo()
    const v = view({ filters: [contains('전표')] })
    expect(ids(memo(list, v, COLS, ctx))).toEqual([1, 2])
    expect(ids(memo(list, v, COLS, { ...ctx, pinned: new Map([[-100, 1]]) }))).toEqual([1, -100, 2])
  })
})

describe('createRowsMemo', () => {
  it('keeps the order when only a cell outside the sort and filter keys changed, and sorts again otherwise', () => {
    const memo = createRowsMemo()
    const v = view({ sort: [{ key: 'name', dir: 'asc' }] })
    const list = [gridItem(1, { name: 'b' }), gridItem(2, { name: 'a' })]
    const first = memo(list, v, COLS, ctx)
    expect(items(first).map((i) => i.id)).toEqual([2, 1])
    const edited = [{ ...list[0], fields: { menu_path: 'm' } }, list[1]]
    const second = memo(edited, v, COLS, ctx)
    expect(items(second)[1]).toBe(edited[0]) // the new object, in the old place
    const renamed = [list[0], { ...list[1], name: 'c' }]
    expect(items(memo(renamed, v, COLS, ctx)).map((i) => i.id)).toEqual([1, 2])
    expect(memo(renamed, v, COLS, ctx)).toBe(memo(renamed, v, COLS, ctx))
  })

  it('under 내 것만, a row whose owner changes shows or goes, and turning it on or off plans again', () => {
    const memo = createRowsMemo()
    const v = view({ sort: [{ key: 'name', dir: 'asc' }] })
    const list = [gridItem(1, { name: 'b', ownerId: 8 }), gridItem(2, { name: 'a', ownerId: 5, createdBy: 5 })]
    const mine = { ...ctx, mine: 8 }
    expect(items(memo(list, v, COLS, mine)).map((i) => i.id)).toEqual([1])
    const given = [list[0], { ...list[1], ownerId: 8, ownerIds: [8] }]
    expect(items(memo(given, v, COLS, mine)).map((i) => i.id)).toEqual([2, 1])
    expect(items(memo(list, v, COLS, mine)).map((i) => i.id)).toEqual([1])
    expect(items(memo(list, v, COLS, ctx)).map((i) => i.id)).toEqual([2, 1])
  })
})

describe('createRowsMemo and comment counts', () => {
  const CMT: ColumnDef = { key: 'count:comments', label: '댓글', kind: 'count', readOnly: true, required: false, width: 56 }
  const cols = [...COLS, CMT]
  const list = [gridItem(1, { name: 'b' }), gridItem(2, { name: 'a' })]
  const cells = gridContext()
  const at = (counts: CommentCounts) => ({ ...ctx, cells: withComments(cells, counts) })
  const ids = (rows: Row[]) => items(rows).map((i) => i.id)

  it('new counts alone keep the rows as planned (no sort, filter or group on 댓글); other cells plan again', () => {
    const memo = createRowsMemo()
    for (const v of [view(), view({ sort: [{ key: 'name', dir: 'asc' }] }), view({ groupBy: 'status' })]) {
      const first = memo(list, v, cols, at(new Map()))
      expect(memo(list, v, cols, at(new Map([[1, { _row: 3 }]])))).toBe(first) // the same array: neither planned nor rebuilt
      expect(memo(list, v, cols, at(new Map([[2, { name: 1 }]])))).toBe(first)
    }
    const v = view({ sort: [{ key: 'name', dir: 'asc' }] })
    const first = memo(list, v, cols, at(new Map()))
    expect(memo(list, v, cols, { ...ctx, cells: withComments(gridContext(), new Map()) })).not.toBe(first)
  })

  it('a view sorted or filtered on 댓글 plans again when the counts change', () => {
    const memo = createRowsMemo()
    const byComments = view({ sort: [{ key: 'count:comments', dir: 'desc' }] })
    expect(ids(memo(list, byComments, cols, at(new Map([[2, { name: 1 }]]))))).toEqual([2, 1])
    expect(ids(memo(list, byComments, cols, at(new Map([[1, { _row: 3 }]]))))).toEqual([1, 2])
    const withAny = view({ filters: [{ key: 'count:comments', op: 'between', value: [1, 99] }] })
    expect(ids(memo(list, withAny, cols, at(new Map([[2, { name: 1 }]]))))).toEqual([2])
    expect(ids(memo(list, withAny, cols, at(new Map([[1, { name: 1 }]]))))).toEqual([1])
  })
})

describe('createRowsMemo and attachment counts', () => {
  const FILES: ColumnDef = { key: 'count:attachments', label: '첨부', kind: 'count', readOnly: true, required: false, width: 56 }
  const CMT: ColumnDef = { key: 'count:comments', label: '댓글', kind: 'count', readOnly: true, required: false, width: 56 }
  const cols = [...COLS, FILES, CMT]
  const list = [gridItem(1, { name: 'b' }), gridItem(2, { name: 'a' })]
  const cells = gridContext()
  const noComments: CommentCounts = new Map()
  const at = (files: ReadonlyMap<number, number>, comments = noComments) =>
    ({ ...ctx, cells: withAttachments(withComments(cells, comments), files) })
  const ids = (rows: Row[]) => items(rows).map((i) => i.id)

  it('new counts alone keep the rows as planned, also in a view sorted on 댓글', () => {
    const memo = createRowsMemo()
    for (const v of [view(), view({ sort: [{ key: 'name', dir: 'asc' }] }), view({ sort: [{ key: 'count:comments', dir: 'desc' }] })]) {
      const first = memo(list, v, cols, at(new Map()))
      expect(memo(list, v, cols, at(new Map([[1, 3]])))).toBe(first)
      expect(memo(list, v, cols, at(new Map([[2, 1]])))).toBe(first)
    }
  })

  it('a view sorted or filtered on 첨부 plans again when they change', () => {
    const memo = createRowsMemo()
    const byFiles = view({ sort: [{ key: 'count:attachments', dir: 'desc' }] })
    expect(ids(memo(list, byFiles, cols, at(new Map([[2, 1]]))))).toEqual([2, 1])
    expect(ids(memo(list, byFiles, cols, at(new Map([[1, 5], [2, 1]]))))).toEqual([1, 2])
    const withAny = view({ filters: [{ key: 'count:attachments', op: 'between', value: [1, 99] }] })
    expect(ids(memo(list, withAny, cols, at(new Map([[2, 1]]))))).toEqual([2])
    expect(ids(memo(list, withAny, cols, at(new Map([[1, 1]]))))).toEqual([1])
    // Both counts changing at once, in a view sorted on 첨부: planned again.
    const first = memo(list, byFiles, cols, at(new Map([[2, 1]])))
    expect(memo(list, byFiles, cols, at(new Map([[2, 1], [1, 2]]), new Map([[1, { _row: 1 }]])))).not.toBe(first)
  })

  it('첨부 reads the count of the row\'s item', () => {
    expect(computeRows(list, view({ sort: [{ key: 'count:attachments', dir: 'asc' }] }), cols, at(new Map([[1, 0], [2, 4]])))
      .filter((r) => r.kind === 'item').map((r) => (r as { item: ItemDto }).item.id)).toEqual([1, 2])
  })
})

describe('createRowsMemo and 영향확인 counts', () => {
  const IMPACT: ColumnDef = { key: 'count:impact', label: '영향', kind: 'count', readOnly: true, required: false, width: 56 }
  const cols = [...COLS, IMPACT]
  const list = [gridItem(1, { name: 'b' }), gridItem(2, { name: 'a' }), gridItem(3, { name: 'c' })]
  const cells = gridContext()
  const at = (flags: ReadonlyMap<number, number>) => ({ ...ctx, cells: withImpact(cells, flags) })
  const ids = (rows: Row[]) => items(rows).map((i) => i.id)

  it('영향확인 필요 is the filter 영향 > 0: it keeps the flagged rows and plans again as flags come and go', () => {
    const memo = createRowsMemo()
    const needed = view({ filters: [{ key: 'count:impact', op: 'gt', value: 0 }] })
    expect(ids(memo(list, needed, cols, at(new Map([[2, 1]]))))).toEqual([2])
    expect(ids(memo(list, needed, cols, at(new Map([[2, 1], [3, 4]]))))).toEqual([2, 3])
    expect(ids(memo(list, needed, cols, at(new Map())))).toEqual([])
    const plain = view()
    const first = memo(list, plain, cols, at(new Map()))
    expect(memo(list, plain, cols, at(new Map([[1, 2]])))).toBe(first) // nothing reads 영향: kept as planned
  })
})

describe('createRowsMemo and 현행 분석 marks', () => {
  const AI: ColumnDef = { key: 'count:ai', label: 'AI 검토 전', kind: 'count', readOnly: true, required: false, width: 72 }
  const PROPOSALS: ColumnDef = { key: 'count:proposals', label: '제안', kind: 'count', readOnly: true, required: false, width: 56 }
  const cols = [...COLS, AI, PROPOSALS]
  const list = [gridItem(1, { name: 'b' }), gridItem(2, { name: 'a' }), gridItem(3, { name: 'c' })]
  const cells = gridContext()
  const at = (marks: [number, { unreviewed: boolean; proposals: Record<string, unknown> }][]) => ({ ...ctx, cells: withAnalysis(cells, new Map(marks)) })
  const ids = (rows: Row[]) => items(rows).map((i) => i.id)

  it('AI 검토 전 is the filter AI 검토 전 > 0: it keeps the rows not reviewed, and a review takes a row out', () => {
    const memo = createRowsMemo()
    const ai = view({ filters: [{ key: 'count:ai', op: 'gt', value: 0 }] })
    const both: [number, { unreviewed: boolean; proposals: Record<string, unknown> }][] = [
      [1, { unreviewed: true, proposals: {} }], [3, { unreviewed: false, proposals: { 'fields.content': '새 값' } }]]
    expect(ids(memo(list, ai, cols, at(both)))).toEqual([1])
    expect(ids(memo(list, ai, cols, at([[3, { unreviewed: false, proposals: { 'fields.content': '새 값' } }]])))).toEqual([])
    expect(ids(computeRows(list, view({ filters: [{ key: 'count:proposals', op: 'gt', value: 0 }] }), cols, at(both)))).toEqual([3])
  })
})

describe('view state', () => {
  const BASE: ColumnDef[] = [{ ...GRID_COLS[0], key: ROW_NUM, label: '#', readOnly: true }, ...GRID_COLS]

  it('applies order, widths and hidden columns, and puts a new column after its neighbour in the template', () => {
    let v = resizeColumn(DEFAULT_VIEW, BASE, 'name', 300)
    v = moveColumn(v, BASE, 'status', 'code')
    v = setHidden(v, BASE, 'system', true)
    const { columns } = applyView(BASE, v)
    expect(columns.map((c) => c.key)).toEqual([ROW_NUM, 'status', 'code', 'name', 'biz', 'originLabel', 'owner', 'fields.menu_path', 'fields.functions'])
    expect(columns.find((c) => c.key === 'name')?.width).toBe(300)
    const pushed = [...BASE.slice(0, 9), extra('fields.new', 'TEXT'), ...BASE.slice(9)]
    expect(applyView(pushed, v).columns.map((c) => c.key).slice(-3)).toEqual(['fields.menu_path', 'fields.new', 'fields.functions'])
    expect(applyView(BASE, setHidden(v, BASE, 'system', false)).columns.map((c) => c.key)).toContain('system')
  })

  it('a 문서화 미완료 list shows the cells to fill right after the frozen columns, hidden or not, and leaves the view alone', () => {
    const v = setHidden(moveColumn(DEFAULT_VIEW, BASE, 'status', 'code'), BASE, 'fields.functions', true)
    const keys = new Set(['fields.menu_path', 'fields.functions'])
    const shown = requiredFirst(BASE, v, keys)
    // status and code are the two frozen columns.
    expect(applyView(BASE, shown).columns.map((c) => c.key)).toEqual(
      [ROW_NUM, 'status', 'code', 'fields.menu_path', 'fields.functions', 'name', 'biz', 'system', 'originLabel', 'owner'])
    expect(applyView(BASE, shown).frozen).toBe(2)
    expect(applyView(BASE, v).columns.map((c) => c.key)).not.toContain('fields.functions')
    expect(requiredFirst(BASE, v, new Set(['fields.gone']))).toBe(v)
  })

  it('a header click sorts, a second reverses, a third clears; Shift adds a key', () => {
    let v = toggleSort(DEFAULT_VIEW, 'name', false)
    expect(v.sort).toEqual([{ key: 'name', dir: 'asc' }])
    v = toggleSort(v, 'code', true)
    expect(v.sort).toEqual([{ key: 'name', dir: 'asc' }, { key: 'code', dir: 'asc' }])
    v = toggleSort(v, 'name', false)
    expect(v.sort).toEqual([{ key: 'name', dir: 'desc' }])
    expect(toggleSort(v, 'name', false).sort).toEqual([])
    expect(setFilter(DEFAULT_VIEW, 'biz', { key: 'biz', op: 'empty' }).filters).toEqual([{ key: 'biz', op: 'empty' }])
    expect(setFilter(setFilter(DEFAULT_VIEW, 'biz', { key: 'biz', op: 'empty' }), 'biz', null).filters).toEqual([])
  })

  it('normalizeView keeps what is valid of a stored or shared view', () => {
    expect(normalizeView(null)).toEqual(DEFAULT_VIEW)
    expect(normalizeView({ rowLines: 3, frozen: 1, groupBy: 'status', sort: [{ key: 'name', dir: 'up' }, { key: 'code', dir: 'desc' }],
      filters: [{ key: 'biz', op: 'empty' }, { key: 'name', op: 'regex' }], columns: [{ key: 'name', width: 5000, hidden: 'yes' }, 7] }))
      .toEqual({ rowLines: 'fit', frozen: 1, groupBy: 'status', sort: [{ key: 'code', dir: 'desc' }], filters: [{ key: 'biz', op: 'empty' }],
        columns: [{ key: 'name', width: 1200, hidden: false }] })
  })
})
