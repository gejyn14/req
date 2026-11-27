import { cleanup, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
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

function show(diff: BaselineDiff) {
  render(<MemoryRouter><BaselineCompareView diff={diff} meta={TEST_META} live={live} /></MemoryRouter>)
}

function cells(label: string): string[] {
  const row = within(screen.getByRole('table', { name: '기준선 비교' })).getByRole('row', { name: label })
  return within(row).getAllByRole('cell').map((c) => c.textContent ?? '')
}

describe('BaselineCompareView', () => {
  afterEach(cleanup)

  it('the fixture holds one diff of each state', () => {
    expect(fixture.states).toEqual(['SAME', 'CHANGED', 'ADDED_SINCE', 'REMOVED_SINCE', 'OUTSIDE'])
    expect(DIFFS.map((d) => d.state)).toEqual(fixture.states)
  })

  it('SAME: each cell before and now, with the names each side had, and nothing marked', () => {
    show(diffOf('SAME'))
    expect(screen.getByRole('status').textContent).toBe('기준선과 같습니다.')
    expect(screen.getByRole('columnheader', { name: '기준선 · 현행 기준선' })).toBeTruthy()
    expect(cells('화면명')).toEqual(['계좌조회', '계좌조회'])
    expect(cells('업무')).toEqual(['증거금', '위탁증거금'])
    expect(cells('메뉴 경로')).toEqual(['증거금 > 조회', '증거금 > 조회'])
    expect(screen.queryByText('변경')).toBeNull()
  })

  it('CHANGED: the changed cell is marked, the others not', () => {
    show({ ...diffOf('CHANGED'), document: null, children: [], links: [] })
    expect(screen.getByRole('status').textContent).toBe('기준선 이후 1개 값이 바뀌었습니다.')
    expect(cells('화면명')).toEqual(['계좌조회', '위탁계좌조회'])
    expect(screen.getAllByText('변경')).toHaveLength(1)
  })

  it('CHANGED with its document: each block edit in order, the drawing, and the document as kept', () => {
    show({ ...diffOf('CHANGED'), children: [], links: [] })
    expect(screen.getByRole('status').textContent).toBe('기준선 이후 1개 값과 문서가 바뀌었습니다.')
    const doc = screen.getByRole('region', { name: '문서 비교' })
    const edits = within(doc).getAllByRole('listitem').map((li) => li.textContent)
    expect(edits).toEqual([
      '변경문단계좌번호로 조회한다.계좌번호나 고객번호로 조회한다.',
      '추가표 행고객번호 | 9자리',
      '삭제제목 2제약',
    ])
    expect(within(doc).getByText('그림이 바뀌었습니다.')).toBeTruthy()
    expect(within(doc).getByRole('link', { name: '기준선 문서 보기' }).getAttribute('href')).toBe('/baselines/7/items/41')
  })

  it('a document only restyled, or the same, reads as the same; only its document changed reads so', () => {
    const d = diffOf('CHANGED')
    show({ ...d, changed: [], document: { before: true, after: true, blocks: [], drawingChanged: true }, children: [], links: [] })
    expect(screen.getByRole('status').textContent).toBe('기준선 이후 문서가 바뀌었습니다.')
    cleanup()
    show({ ...diffOf('SAME'), document: { before: true, after: true, blocks: [], drawingChanged: false } })
    expect(within(screen.getByRole('region', { name: '문서 비교' })).getByText('문서는 기준선과 같습니다.')).toBeTruthy()
  })

  it('names each child row added, removed or changed with its cells then and now, and each link gained or lost', () => {
    show(diffOf('CHANGED'))
    expect(screen.getByRole('status').textContent).toBe('기준선 이후 1개 값, 문서, 화면 IO 항목 2건, 연결 2건이 바뀌었습니다.')
    const children = screen.getByRole('region', { name: '화면 IO 항목 비교' })
    expect(within(children).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      '변경ORD_NO 주문번호데이터 타입CHAR(10)CHAR(12)',
      '추가ORD_DT 주문일자',
    ])
    const links = screen.getByRole('region', { name: '연결 비교' })
    expect(within(links).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      '추가사용PGM-0007 주문 조회',
      '삭제단위테스트UT-0008 주문 조회 시험',
    ])
    expect(within(links).getByText('UT-0008').title).toBe('주문 조회 시험. 이 기준선에 담지 않은 업무의 항목입니다. 지금은 없는 항목입니다.')
    expect(within(links).queryByRole('button')).toBeNull()
    cleanup()
    show({ ...diffOf('CHANGED'), changed: [], document: null, links: [] })
    expect(screen.getByRole('status').textContent).toBe('기준선 이후 화면 IO 항목 2건이 바뀌었습니다.')
    expect(screen.queryByRole('region', { name: '연결 비교' })).toBeNull()
  })

  it('ADDED_SINCE: 기준선 이후 추가, and only the current side', () => {
    show(diffOf('ADDED_SINCE'))
    expect(screen.getByRole('status').textContent).toBe('기준선 이후 추가')
    expect(cells('화면명')).toEqual(['', '계좌조회'])
  })

  it('REMOVED_SINCE: 기준선 이후 삭제, and only the baseline side', () => {
    show(diffOf('REMOVED_SINCE'))
    expect(screen.getByRole('status').textContent).toBe('기준선 이후 삭제')
    expect(cells('화면명')).toEqual(['계좌조회', ''])
  })

  it('OUTSIDE: 기준선 밖, as the 기준선 never kept the item\'s 업무, and only the current side', () => {
    show(diffOf('OUTSIDE'))
    expect(screen.getByRole('status').textContent).toBe('기준선 밖: 이 기준선은 이 항목의 업무를 담지 않았습니다.')
    expect(cells('화면명')).toEqual(['', '계좌조회'])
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
