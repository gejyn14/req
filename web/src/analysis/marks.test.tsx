import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from '../api/http'
import { GRID_COLS, gridItem, testUser } from '../grid/testing'
import { RunCard } from './AnalysisPage'
import { AnalysisStrip } from './AnalysisStrip'
import { analysisApi, reviewableIds, type ItemMark } from './api'
import { cursorBox, ProposalBar } from './ProposalBar'

const BA = testUser(5, 'BA', [3])
const OTHER_BA = testUser(6, 'BA', [4])
const DEV = testUser(7, 'DEV', [3])
const ADMIN = testUser(1, 'ADMIN', [])

const items = new Map([
  [1, gridItem(1, { bizId: 3 })],
  [2, gridItem(2, { bizId: 3 })],
  [3, gridItem(3, { bizId: 4 })],
  [4, gridItem(4, { bizId: 3 })],
])
const marks = new Map([
  [1, { unreviewed: true, proposals: {} }],
  [2, { unreviewed: false, proposals: { name: '사용자를 이름으로 찾습니다.' } }],
  [3, { unreviewed: true, proposals: {} }],
])

describe('검토 완료 of selected rows', () => {
  it('takes the rows not reviewed yet of 업무 the user is a BA of; ADMIN any; others none', () => {
    expect(reviewableIds([1, 2, 3, 4], marks, items, BA)).toEqual([1])
    expect(reviewableIds([1, 2, 3, 4], marks, items, OTHER_BA)).toEqual([3])
    expect(reviewableIds([1, 2, 3, 4], marks, items, ADMIN)).toEqual([1, 3])
    expect(reviewableIds([1, 3], marks, items, DEV)).toEqual([])
  })
})

describe('ProposalBar', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  const draw = (user = BA) => {
    const cursor = cursorBox()
    const onDone = vi.fn()
    render(<ProposalBar cursor={cursor} marks={marks} items={items} columns={GRID_COLS} user={user} onDone={onDone} />)
    return { cursor, onDone }
  }

  it('shows the active cell\'s proposal; a BA of its 업무 applies it as their own edit', async () => {
    const apply = vi.spyOn(analysisApi, 'apply').mockResolvedValue(undefined)
    const { cursor, onDone } = draw()
    expect(screen.queryByRole('region', { name: '현행 분석 제안' })).toBeNull()
    act(() => cursor.set({ id: 1, key: 'name' })) // marked, but no proposal on the cell
    expect(screen.queryByRole('region', { name: '현행 분석 제안' })).toBeNull()
    act(() => cursor.set({ id: 2, key: 'name' }))
    const bar = screen.getByRole('region', { name: '현행 분석 제안' })
    expect(bar.textContent).toContain('C2 · 화면명 사용자를 이름으로 찾습니다.')
    fireEvent.click(screen.getByRole('button', { name: '적용' }))
    expect(apply).toHaveBeenCalledWith(2, 'name')
    await waitFor(() => expect(onDone).toHaveBeenCalledWith('제안을 적용했습니다.'))
  })

  it('dismisses it; another 업무\'s BA reads it without the buttons', async () => {
    const dismiss = vi.spyOn(analysisApi, 'dismiss').mockResolvedValue(undefined)
    const first = draw()
    act(() => first.cursor.set({ id: 2, key: 'name' }))
    fireEvent.click(screen.getByRole('button', { name: '무시' }))
    expect(dismiss).toHaveBeenCalledWith(2, 'name')
    await waitFor(() => expect(first.onDone).toHaveBeenCalledWith('제안을 무시했습니다.'))
    cleanup()
    const other = draw(OTHER_BA)
    act(() => other.cursor.set({ id: 2, key: 'name' }))
    expect(screen.getByRole('region', { name: '현행 분석 제안' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: '적용' })).toBeNull()
  })
})

describe('AnalysisStrip', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  const MARK: ItemMark = {
    unreviewed: true, run: '현행 분석 2026-12-01', reviewedAt: null, reviewedBy: null, fields: ['name'],
    proposals: { 'fields.menu_path': '관리 > 사용자', document: { version: 9, name: '현행 분석 2026-12-08' } }, document: true, canReview: true,
    linked: [],
  }

  it('says AI 작성 · 검토 전 with its run, confirms the item, and applies or dismisses each proposal', async () => {
    vi.spyOn(api, 'get').mockResolvedValue(MARK)
    const post = vi.spyOn(api, 'post').mockResolvedValue({ reviewed: 1 })
    const onMark = vi.fn()
    render(<AnalysisStrip projectId={9} itemId={2} mark={{ unreviewed: true, proposals: {} }} again={null} columns={GRID_COLS} onMark={onMark} />)
    const strip = await screen.findByRole('region', { name: '현행 분석' })
    expect(strip.textContent).toContain('AI 작성 · 검토 전')
    expect(strip.textContent).toContain('현행 분석 2026-12-01')
    expect(onMark).toHaveBeenCalledWith(MARK)
    fireEvent.click(screen.getByRole('button', { name: '검토 완료' }))
    expect(post).toHaveBeenLastCalledWith('/api/projects/9/analysis/review', { ids: [2] })
    await screen.findByText('검토 완료로 바꿨습니다.')
    // the document's proposal is a version: it is seen and restored in 버전 기록, so it has no 적용 here
    expect(screen.getAllByRole('button', { name: '적용' })).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: '적용' }))
    expect(post).toHaveBeenLastCalledWith('/api/items/2/analysis/apply', { field: 'fields.menu_path' })
    await screen.findByText('제안을 적용했습니다.')
    fireEvent.click(screen.getAllByRole('button', { name: '무시' })[1])
    expect(post).toHaveBeenLastCalledWith('/api/items/2/analysis/dismiss', { field: 'document' })
  })

  it('says 검토 완료 with who and when once reviewed, without the button', async () => {
    vi.spyOn(api, 'get').mockResolvedValue({ ...MARK, unreviewed: false, reviewedBy: '박BA', reviewedAt: '2026-12-02T01:00:00Z', proposals: {} })
    render(<AnalysisStrip projectId={9} itemId={2} mark={{ unreviewed: false, proposals: {} }} again={null} columns={GRID_COLS} onMark={vi.fn()} />)
    const strip = await screen.findByRole('region', { name: '현행 분석' })
    expect(strip.textContent).toContain('검토 완료 · 박BA · 2026-12-02 10:00')
    expect(screen.queryByRole('button', { name: '검토 완료' })).toBeNull()
  })
})

describe('RunCard', () => {
  it('counts the run\'s warnings and lists each', () => {
    const run = {
      id: 1, fileName: 'wings.zip', label: '현행 분석 2026-12-01', state: 'DONE' as const, phase: '', total: 4, done: 4, startedAt: '2026-12-01T00:00:00Z',
      finishedAt: '2026-12-01T00:00:09Z', userName: '김민준', problems: [], error: null,
      summary: { created: 3, updated: 0, proposed: 0, unchanged: 0, links: 1, documents: 0, versions: 0, warnings: ['SCR-9: 문서가 없는 항목입니다.'] },
    }
    render(<RunCard run={run} onResume={() => {}} onErrors={() => {}} />)
    expect(screen.getByRole('list', { name: '요약' }).textContent).toContain('경고 1')
    expect(screen.getByRole('list', { name: '경고' }).textContent).toBe('SCR-9: 문서가 없는 항목입니다.')
  })
})

