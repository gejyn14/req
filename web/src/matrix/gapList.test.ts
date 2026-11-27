import { describe, expect, it } from 'vitest'
import type { MatrixItem, TraceMatrixView } from '../api/types'
import { afterAction, groupGaps, groupIds, linesOf, rangeIds } from './gapList'

const item = (id: number, parentId: number | null = null): MatrixItem => ({
  id, type: parentId ? 'TABLE_COLUMN' : 'TABLE', code: `C${id}`, name: '', status: '', origin: '신규', bizId: 1, systemId: null, parentId,
})
const items = Object.fromEntries([item(1), item(2), item(3, 2), item(4, 2), item(5), item(6, 5)].map((i) => [String(i.id), i]))

describe('groupGaps', () => {
  it('folds each child under its parent, a parent not in the list heading only its children', () => {
    const groups = groupGaps([1, 2, 3, 4, 6], items)
    expect(groups).toEqual([
      { id: 1, listed: true, children: [] },
      { id: 2, listed: true, children: [3, 4] },
      { id: 5, listed: false, children: [6] },
    ])
    expect(groups.map(groupIds)).toEqual([[1], [2, 3, 4], [6]])
  })

  it('takes a range of drawn rows either way round, an open group’s children each a row', () => {
    const lines = linesOf(groupGaps([1, 2, 3, 4, 6], items), new Set([2]))
    expect(lines.map((l) => l.child ?? l.group.id)).toEqual([1, 2, 3, 4, 5])
    expect(new Set(rangeIds(lines, 3, 1))).toEqual(new Set([2, 3, 4]))
    expect(new Set(rangeIds(lines, 0, 4))).toEqual(new Set([1, 2, 3, 4, 6]))
  })
})

describe('afterAction', () => {
  const view = (): TraceMatrixView => ({
    at: '', columns: [], items, rows: [],
    gaps: [{ gap: 'NEW_WITHOUT_REQ', label: '', ids: [1, 2, 3] }, { gap: 'UNDOCUMENTED', label: '', ids: [1] }],
    notApplicable: [{ id: 5, gap: 'NEW_WITHOUT_REQ', reason: '예전 사유', by: '김BA', at: 'a' }],
  })

  it('a link takes the items out of 요구사항 없는 신규 항목 only', () => {
    const v = afterAction(view(), { kind: 'link', reqId: 9, ids: [1, 3] }, '박BA', 'b')
    expect(v.gaps.map((g) => g.ids)).toEqual([[2], [1]])
    expect(v.notApplicable.map((n) => n.id)).toEqual([5])
  })

  it('해당 없음 moves them to its list with who and when, a new reason replacing the old', () => {
    const v = afterAction(view(), { kind: 'setAside', gap: 'NEW_WITHOUT_REQ', reason: '공통', ids: [5, 2] }, '박BA', 'b')
    expect(v.gaps[0].ids).toEqual([1, 3])
    expect(v.notApplicable).toEqual([{ id: 5, gap: 'NEW_WITHOUT_REQ', reason: '공통', by: '박BA', at: 'b' }, { id: 2, gap: 'NEW_WITHOUT_REQ', reason: '공통', by: '박BA', at: 'b' }])
  })

  it('its undo takes them off the 해당 없음 list', () => {
    expect(afterAction(view(), { kind: 'undo', ids: [5] }, '박BA', 'b').notApplicable).toEqual([])
  })
})
