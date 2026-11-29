import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from '../api/http'
import type { HistoryEntry } from '../api/types'
import { GRID_COLS, gridContext, gridItem, testUser } from '../grid/testing'
import { HistoryTab } from './HistoryTab'
import { TEST_META } from './testing'

function entry(id: number, over: Partial<HistoryEntry>): HistoryEntry {
  return {
    id, itemId: 1, batchId: `b${id}`, changedBy: 3, changedByName: '김민준', changedAt: `2026-11-24T0${id}:00:00Z`, op: 'UPDATE', field: null,
    oldValue: null, newValue: null, ...over,
  } as HistoryEntry
}

const ADMIN = testUser(1, 'ADMIN')

describe('HistoryTab', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('an attachment row reads as 첨부 추가 / 삭제 / 복원 with the file name, and has no 되돌리기', async () => {
    const file = { id: 7, fileName: '화면 설명서.pdf' }
    vi.spyOn(api, 'get').mockResolvedValue([
      entry(1, { field: 'attachments', newValue: file }),
      entry(2, { field: 'attachments', oldValue: file }),
      entry(3, { field: 'attachments', newValue: file }),
      entry(4, { field: 'name', oldValue: 'a', newValue: 'b' }),
    ])
    render(<HistoryTab item={gridItem(1)} columns={GRID_COLS} ctx={gridContext()} meta={TEST_META} me={ADMIN} />)
    const table = await screen.findByRole('table', { name: '변경 이력' })
    const rows = within(table).getAllByRole('row').slice(1) // newest first
    const text = (r: HTMLElement) => within(r).getAllByRole('cell').slice(2, 6).map((c) => c.textContent)
    expect(text(rows[1])).toEqual(['첨부 복원', '첨부', '', '화면 설명서.pdf'])
    expect(text(rows[2])).toEqual(['첨부 삭제', '첨부', '화면 설명서.pdf', ''])
    expect(text(rows[3])).toEqual(['첨부 추가', '첨부', '', '화면 설명서.pdf'])
    for (const r of rows.slice(1)) expect(within(r).queryByRole('button', { name: '되돌리기' })).toBeNull()
    expect(within(rows[0]).getByRole('button', { name: '되돌리기' })).toBeTruthy()
  })

  it('a link note reads as 메모 after the other end\'s code, and a CRUD change still reads as its letters', async () => {
    vi.spyOn(api, 'get').mockResolvedValue([
      entry(1, { field: 'link.REQ_ITEM', oldValue: { id: 5, code: 'SCR-5', attrs: {} }, newValue: { id: 5, code: 'SCR-5', attrs: { note: '조회 조건을 바꾼다' } } }),
      entry(2, { field: 'link.USES', oldValue: { id: 6, code: 'TBL-6', attrs: { crud: 'R' } }, newValue: { id: 6, code: 'TBL-6', attrs: { crud: 'RU' } } }),
    ])
    render(<HistoryTab item={gridItem(1)} columns={GRID_COLS} ctx={gridContext()} meta={TEST_META} me={ADMIN} />)
    const table = await screen.findByRole('table', { name: '변경 이력' })
    const text = (r: HTMLElement) => within(r).getAllByRole('cell').slice(4, 6).map((c) => c.textContent)
    const rows = within(table).getAllByRole('row').slice(1)
    expect(text(rows[1])).toEqual(['SCR-5', 'SCR-5 (메모: 조회 조건을 바꾼다)'])
    expect(text(rows[0])).toEqual(['TBL-6 (R)', 'TBL-6 (RU)'])
  })

  it('a body change reads as text, from an old plain value and from a field no longer shown', async () => {
    const body = (text: string) => ({ doc: { type: 'doc', content: [{ type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text }] }] }, text })
    vi.spyOn(api, 'get').mockResolvedValue([
      entry(1, { field: 'fields.content', oldValue: '옮기기 전 본문', newValue: body('새 본문') }),
      entry(2, { field: 'fields.gone', oldValue: body('지운 칸'), newValue: null }),
    ])
    const columns = [...GRID_COLS, { key: 'fields.content', label: '요구사항 내용', kind: 'field' as const, fieldType: 'RICH_TEXT' as const,
      readOnly: false, required: false, width: 100 }]
    render(<HistoryTab item={gridItem(1)} columns={columns} ctx={gridContext()} meta={TEST_META} me={ADMIN} />)
    const table = await screen.findByRole('table', { name: '변경 이력' })
    const rows = within(table).getAllByRole('row').slice(1)
    const text = (r: HTMLElement) => within(r).getAllByRole('cell').slice(3, 6).map((c) => c.textContent)
    expect(text(rows[1])).toEqual(['요구사항 내용', '옮기기 전 본문', '새 본문'])
    expect(text(rows[0])).toEqual(['fields.gone', '지운 칸', ''])
  })

  it('a 현행 시스템 change reads by name where the project shows no 현행 시스템 column', async () => {
    vi.spyOn(api, 'get').mockResolvedValue([entry(1, { field: 'system', oldValue: null, newValue: 2 })])
    render(<HistoryTab item={gridItem(1)} columns={GRID_COLS.filter((c) => c.key !== 'system')} ctx={gridContext()} meta={TEST_META} me={ADMIN} />)
    const table = await screen.findByRole('table', { name: '변경 이력' })
    const row = within(table).getAllByRole('row')[1]
    expect(within(row).getAllByRole('cell').slice(3, 6).map((c) => c.textContent)).toEqual(['현행 시스템', '', 'WINGS+'])
  })

  it('a comment\'s file reads as 댓글 첨부 추가 / 삭제 / 복원 with its name, and has no 되돌리기', async () => {
    const file = { id: 9, fileName: '캡처.png', commentId: 40 }
    vi.spyOn(api, 'get').mockResolvedValue([
      entry(1, { field: 'attachments', newValue: file }),
      entry(2, { field: 'attachments', oldValue: file }),
      entry(3, { field: 'attachments', newValue: file }),
    ])
    render(<HistoryTab item={gridItem(1)} columns={GRID_COLS} ctx={gridContext()} meta={TEST_META} me={ADMIN} />)
    const table = await screen.findByRole('table', { name: '변경 이력' })
    const rows = within(table).getAllByRole('row').slice(1)
    const text = (r: HTMLElement) => within(r).getAllByRole('cell').slice(2, 6).map((c) => c.textContent)
    expect(rows.map(text)).toEqual([
      ['댓글 첨부 복원', '댓글 첨부', '', '캡처.png'],
      ['댓글 첨부 삭제', '댓글 첨부', '캡처.png', ''],
      ['댓글 첨부 추가', '댓글 첨부', '', '캡처.png'],
    ])
    expect(within(table).queryByRole('button', { name: '되돌리기' })).toBeNull()
  })

  it('되돌리기 only on the changes the user may make now: a BA on a 현업 요구사항 someone else wrote, its triage cells', async () => {
    const rows = [
      entry(1, { field: 'name', oldValue: 'a', newValue: 'b' }),
      entry(2, { field: 'status', oldValue: '작성중', newValue: '검토중' }),
      entry(3, { field: 'fields.menu_path', oldValue: 'x', newValue: 'y' }),
    ]
    vi.spyOn(api, 'get').mockImplementation(async () => structuredClone(rows))
    const req = gridItem(1, { type: 'BIZ_REQ', bizId: 3, createdBy: 8 })
    const fields = async () => {
      const table = await screen.findByRole('table', { name: '변경 이력' })
      return within(table).getAllByRole('row').slice(1)
        .filter((r) => within(r).queryByRole('button', { name: '되돌리기' }))
        .map((r) => within(r).getAllByRole('cell')[3].textContent)
    }
    const { unmount } = render(<HistoryTab item={req} columns={GRID_COLS} ctx={gridContext()} meta={TEST_META} me={testUser(3, 'BA')} />)
    expect(await fields()).toEqual(['상태'])
    unmount()
    const author = render(<HistoryTab item={req} columns={GRID_COLS} ctx={gridContext()} meta={TEST_META} me={testUser(8, 'BUSINESS')} />)
    expect(await fields()).toEqual(['메뉴 경로', '상태', '화면명'])
    author.unmount()
    render(<HistoryTab item={req} columns={GRID_COLS} ctx={gridContext()} meta={TEST_META} me={testUser(20, 'VIEWER')} />)
    expect(await fields()).toEqual([])
  })

  it('the workflow\'s rows read as notes: what moved a status, a round, an answer, answers cleared; none has 되돌리기', async () => {
    vi.spyOn(api, 'get').mockResolvedValue([
      entry(1, { op: 'EVENT', field: 'round', newValue: { round: 1, reason: 'REQUEST', recipients: [5, 6] }, cause: 'REQUEST_CONFIRM' }),
      entry(2, { field: 'status', oldValue: '작성중', newValue: '확인요청', cause: 'REQUEST_CONFIRM' }),
      entry(3, { op: 'EVENT', field: 'answer', newValue: { round: 1, user: 5, answer: 'CONFIRMED' }, cause: 'CONFIRM' }),
      entry(4, { op: 'EVENT', field: 'answer', oldValue: { round: 1, users: [5] }, newValue: null, cause: 'AUTO:CONTENT_CHANGED' }),
      entry(5, { field: 'status', oldValue: '확인요청', newValue: '확인완료', cause: 'AUTO:ALL_CONFIRMED' }),
    ])
    const columns = GRID_COLS.map((c) => (c.key === 'status' ? { ...c, readOnly: true, choices: ['작성중', '확인요청', '확인완료'] } : c))
    render(<HistoryTab item={gridItem(1, { type: 'BA_REQ' })} columns={columns} ctx={gridContext()} meta={TEST_META} me={ADMIN} />)
    const table = await screen.findByRole('table', { name: '변경 이력' })
    const text = (r: HTMLElement) => within(r).getAllByRole('cell').slice(2, 6).map((c) => c.textContent)
    expect(within(table).getAllByRole('row').slice(1).map(text)).toEqual([
      ['자동 · 모두 확인', '상태', '확인요청', '확인완료'],
      ['답변 초기화', '1차 확인', '', '내용이 바뀌어 다시 확인할 사람: 김민준'],
      ['답변', '1차 확인', '', '김민준 확인'],
      ['확인요청', '상태', '작성중', '확인요청'],
      ['확인요청', '1차 확인', '', '확인요청 · 확인할 사람: 김민준, 이서연'],
    ])
    expect(within(table).queryByRole('button', { name: '되돌리기' })).toBeNull()
  })

  it('a change made through AI 연결 keeps its 작업 with AI beside it, and can be undone like any edit', async () => {
    vi.spyOn(api, 'get').mockResolvedValue([
      entry(1, { field: 'name', oldValue: 'a', newValue: 'b', cause: 'MCP' }),
      entry(2, { field: 'name', oldValue: 'b', newValue: 'c' }),
    ])
    render(<HistoryTab item={gridItem(1)} columns={GRID_COLS} ctx={gridContext()} meta={TEST_META} me={ADMIN} />)
    const table = await screen.findByRole('table', { name: '변경 이력' })
    const rows = within(table).getAllByRole('row').slice(1) // newest first
    const op = (r: HTMLElement) => within(r).getAllByRole('cell')[2].textContent
    expect(op(rows[0])).toBe('수정')
    expect(op(rows[1])).toBe('수정 · AI')
    expect(within(rows[1]).getByRole('button', { name: '되돌리기' })).toBeTruthy()
  })
})
