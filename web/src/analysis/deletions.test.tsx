import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from '../api/http'
import type { HistoryEntry } from '../api/types'
import { eventNote } from '../flow/notes'
import { GRID_COLS, gridItem, testUser } from '../grid/testing'
import { RunCard } from './AnalysisPage'
import { AnalysisStrip } from './AnalysisStrip'
import { analysisApi, deletableIds, proposalText, type ItemMark } from './api'
import { cursorBox, ProposalBar } from './ProposalBar'

/** The user's ruling of 2026-11-28: a rerun shows what the newer file no longer has as 삭제 제안 for the BA to decide. */

const BA = testUser(5, 'BA', [3])
const DEV = testUser(7, 'DEV', [3])
const USES = { ...GRID_COLS[0], key: 'link:USES:out', label: '사용 테이블' }
const COLS = [...GRID_COLS, USES]

const items = new Map([
  [1, gridItem(1, { bizId: 3 })],
  [2, gridItem(2, { bizId: 3 })],
  [3, gridItem(3, { bizId: 4 })],
])
const marks = new Map([
  [1, { unreviewed: false, proposals: { delete: { run: '현행 분석 2026-12-02' } } }],
  [2, { unreviewed: false, proposals: { 'delete:link:USES:out': ['TB_OLD'], name: '새 이름' } }],
  [3, { unreviewed: false, proposals: { delete: { run: '현행 분석 2026-12-02' } } }],
])

describe('삭제 제안 받아들이기 of selected rows', () => {
  it('takes the rows with a 삭제 제안 of 업무 the user is a BA of', () => {
    expect(deletableIds([1, 2, 3], marks, items, BA)).toEqual([1])
    expect(deletableIds([1, 2, 3], marks, items, DEV)).toEqual([])
  })

  it('a 삭제 제안 says which run no longer has it', () => {
    expect(proposalText({ run: '현행 분석 2026-12-02' })).toBe('현행 분석 2026-12-02에 없습니다')
  })
})

describe('ProposalBar of a 삭제 제안', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  const draw = (user = BA) => {
    const cursor = cursorBox()
    const onDone = vi.fn()
    render(<ProposalBar cursor={cursor} marks={marks} items={items} columns={COLS} user={user} onDone={onDone} />)
    return { cursor, onDone }
  }

  it('shows the row\'s on any of its cells; a BA moves it to 휴지통 or leaves it', async () => {
    const apply = vi.spyOn(analysisApi, 'apply').mockResolvedValue(undefined)
    const dismiss = vi.spyOn(analysisApi, 'dismiss').mockResolvedValue(undefined)
    const { cursor, onDone } = draw()
    act(() => cursor.set({ id: 1, key: 'fields.menu_path' }))
    const bar = screen.getByRole('region', { name: '현행 분석 삭제 제안' })
    expect(bar.textContent).toContain('삭제 제안C1 현행 분석 2026-12-02에 없습니다')
    fireEvent.click(screen.getByRole('button', { name: '휴지통으로' }))
    expect(apply).toHaveBeenCalledWith(1, 'delete')
    await waitFor(() => expect(onDone).toHaveBeenCalledWith('휴지통으로 옮겼습니다.'))
    fireEvent.click(screen.getByRole('button', { name: '그대로 두기' }))
    expect(dismiss).toHaveBeenCalledWith(1, 'delete')
    await waitFor(() => expect(onDone).toHaveBeenCalledWith('그대로 두었습니다.'))
  })

  it('shows a link column\'s on that column, the cell\'s own proposal on its cell; others read it', async () => {
    const apply = vi.spyOn(analysisApi, 'apply').mockResolvedValue(undefined)
    const first = draw()
    act(() => first.cursor.set({ id: 2, key: 'link:USES:out' }))
    expect(screen.getByRole('region', { name: '현행 분석 삭제 제안' }).textContent).toContain('C2 · 사용 테이블 연결 TB_OLD: 새 현행 분석에 없는 연결입니다')
    fireEvent.click(screen.getByRole('button', { name: '연결 끊기' }))
    expect(apply).toHaveBeenCalledWith(2, 'delete:link:USES:out')
    await waitFor(() => expect(first.onDone).toHaveBeenCalledWith('연결을 끊었습니다.'))
    act(() => first.cursor.set({ id: 2, key: 'name' }))
    expect(screen.getByRole('region', { name: '현행 분석 제안' }).textContent).toContain('새 이름')
    act(() => first.cursor.set({ id: 2, key: 'code' }))
    expect(screen.queryByRole('region', { name: '현행 분석 삭제 제안' })).toBeNull()
    cleanup()
    const dev = draw(DEV)
    act(() => dev.cursor.set({ id: 1, key: 'code' }))
    expect(screen.getByRole('region', { name: '현행 분석 삭제 제안' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: '휴지통으로' })).toBeNull()
  })
})

describe('AnalysisStrip of a 삭제 제안', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  const MARK: ItemMark = {
    unreviewed: false, run: '현행 분석 2026-12-02', reviewedAt: '2026-12-01T01:00:00Z', reviewedBy: '박BA', fields: [], document: false, canReview: true,
    proposals: { delete: { run: '현행 분석 2026-12-02' }, 'delete:link:USES:out': ['TB_OLD'] },
    linked: [1, 2, 3, 4, 5, 6, 7].map((n) => ({ what: '사용처', code: `PGM-${n}`, name: `프로그램 ${n}` })),
  }

  it('says what the item is linked to now, and moves it to 휴지통 or leaves it', async () => {
    vi.spyOn(api, 'get').mockResolvedValue(MARK)
    const post = vi.spyOn(api, 'post').mockResolvedValue(undefined)
    render(<AnalysisStrip projectId={9} itemId={2} mark={{ unreviewed: false, proposals: MARK.proposals }} again={null} columns={COLS} onMark={vi.fn()} />)
    const list = await screen.findByRole('list', { name: '제안' })
    expect(list.textContent).toContain('삭제 제안이 항목현행 분석 2026-12-02에 없습니다. 지금 연결 7건: 사용처 PGM-1, 사용처 PGM-2, 사용처 PGM-3, 사용처 PGM-4, 사용처 PGM-5 외 2건')
    expect(list.textContent).toContain('삭제 제안사용 테이블 연결TB_OLD: 새 현행 분석에 없는 연결입니다.')
    fireEvent.click(screen.getByRole('button', { name: '휴지통으로' }))
    expect(post).toHaveBeenLastCalledWith('/api/items/2/analysis/apply', { field: 'delete' })
    await screen.findByText('휴지통으로 옮겼습니다.')
    fireEvent.click(screen.getByRole('button', { name: '연결 끊기' }))
    expect(post).toHaveBeenLastCalledWith('/api/items/2/analysis/apply', { field: 'delete:link:USES:out' })
    await screen.findByText('연결을 끊었습니다.')
    fireEvent.click(screen.getAllByRole('button', { name: '그대로 두기' })[0])
    expect(post).toHaveBeenLastCalledWith('/api/items/2/analysis/dismiss', { field: 'delete' })
  })
})

describe('이력 and the run of a 삭제 제안', () => {
  const row = (oldValue: unknown): HistoryEntry => ({
    id: 1, itemId: 10, batchId: 'b', changedBy: 3, changedByName: '박BA', changedAt: '2026-11-25T00:00:00Z', op: 'EVENT', field: 'proposal',
    oldValue, newValue: null, cause: null,
  })

  it('a rejected one says it was left', () => {
    expect(eventNote(row({ field: 'delete', value: { run: '현행 분석 2026-12-02' } }), new Map()))
      .toEqual({ op: '삭제 제안 그대로 두기', field: '현행 분석', text: '현행 분석 2026-12-02에 없습니다' })
    expect(eventNote(row({ field: 'delete:link:USES:out', value: ['TB_OLD'] }), new Map()))
      .toEqual({ op: '삭제 제안 그대로 두기', field: 'link:USES:out', text: 'TB_OLD', address: 'link:USES:out' })
  })

  it('a run counts its 삭제 제안', () => {
    const run = {
      id: 1, fileName: 'wings.zip', label: '현행 분석 2026-12-02', state: 'DONE' as const, phase: '', total: 4, done: 4, startedAt: '2026-12-02T00:00:00Z',
      finishedAt: '2026-12-02T00:00:09Z', userName: '김민준', problems: [], error: null,
      summary: { created: 0, updated: 0, proposed: 0, deletions: 3, unchanged: 2, links: 0, documents: 0, versions: 0, warnings: [] },
    }
    render(<RunCard run={run} onResume={() => {}} onErrors={() => {}} />)
    expect(screen.getByRole('list', { name: '요약' }).textContent).toContain('삭제 제안 3')
    cleanup()
  })
})
