import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { makeCellContext } from '../grid/cells'
import { TEST_META } from '../panels/testing'
import type { BaselineDiff, DiffState } from './api'
import { BaselineCompareView, compareRows } from './BaselineCompare'
import fixture from './diffStates.json'

/** One diff per DiffState, as the server writes them (req.baseline.BaselineDiffContractTest pins the file). */
const DIFFS = fixture.diffs as unknown as BaselineDiff[]
const diffOf = (state: DiffState) => DIFFS.find((d) => d.state === state)!

/** The names now: 업무 3 was renamed after the baseline was taken. */
const live = {
  columns: null,
  ctx: makeCellContext({ kind: 'DELIVERABLE', meta: TEST_META, links: [], bizList: [{ id: 3, code: 'MG', name: '위탁증거금', active: true }] }),
}

function cells(label: string): string[] {
  const row = within(screen.getByRole('table', { name: '기준선 비교' })).getByRole('row', { name: label })
  return within(row).getAllByRole('cell').map((c) => c.textContent ?? '')
}

describe('BaselineCompareView', () => {
  afterEach(cleanup)

  it('the fixture holds one diff of each state', () => {
    expect(fixture.states).toEqual(['SAME', 'CHANGED', 'ADDED_SINCE', 'REMOVED_SINCE'])
    expect(DIFFS.map((d) => d.state)).toEqual(fixture.states)
  })

  it('SAME: each cell before and now, with the names each side had, and nothing marked', () => {
    render(<BaselineCompareView diff={diffOf('SAME')} meta={TEST_META} live={live} />)
    expect(screen.getByRole('status').textContent).toBe('기준선과 같습니다.')
    expect(screen.getByRole('columnheader', { name: '기준선 · 현행 기준선' })).toBeTruthy()
    expect(cells('화면명')).toEqual(['계좌조회', '계좌조회'])
    expect(cells('업무')).toEqual(['증거금', '위탁증거금'])
    expect(cells('메뉴 경로')).toEqual(['증거금 > 조회', '증거금 > 조회'])
    expect(screen.queryByText('변경')).toBeNull()
  })

  it('CHANGED: the changed cell is marked, the others not', () => {
    render(<BaselineCompareView diff={diffOf('CHANGED')} meta={TEST_META} live={live} />)
    expect(screen.getByRole('status').textContent).toBe('기준선 이후 1개 값이 바뀌었습니다.')
    expect(cells('화면명')).toEqual(['계좌조회', '위탁계좌조회'])
    expect(screen.getAllByText('변경')).toHaveLength(1)
  })

  it('ADDED_SINCE: 기준선 이후 추가, and only the current side', () => {
    render(<BaselineCompareView diff={diffOf('ADDED_SINCE')} meta={TEST_META} live={live} />)
    expect(screen.getByRole('status').textContent).toBe('기준선 이후 추가')
    expect(cells('화면명')).toEqual(['', '계좌조회'])
  })

  it('REMOVED_SINCE: 기준선 이후 삭제, and only the baseline side', () => {
    render(<BaselineCompareView diff={diffOf('REMOVED_SINCE')} meta={TEST_META} live={live} />)
    expect(screen.getByRole('status').textContent).toBe('기준선 이후 삭제')
    expect(cells('화면명')).toEqual(['계좌조회', ''])
  })

  it('labels come from the baseline\'s template; a field added since shows only once it holds a changed value', () => {
    const d = diffOf('CHANGED')
    const later = { ...d, changed: [...d.changed, 'fields.note'] }
    const columns = [{ key: 'fields.note', label: '비고', kind: 'field' as const, fieldType: 'TEXT' as const, readOnly: false, required: false, width: 100 }]
    expect(compareRows(d, TEST_META, columns).map((r) => r.label)).not.toContain('비고')
    expect(compareRows(later, TEST_META, columns).map((r) => r.label)).toContain('비고')
    expect(compareRows(d, TEST_META, null).find((r) => r.key === 'fields.menu_path')?.label).toBe('메뉴 경로')
  })
})
