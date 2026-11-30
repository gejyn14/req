import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import { api } from '../api/http'
import { BizProvider } from '../biz/BizContext'
import { platform } from '../platform'
import { statusApi, type Kind, type WeeklyReport } from './api'
import { WeeklyPage } from './WeeklyPage'

const P = 7
const GA = 1
const NA = 2

const KINDS: Record<Kind, string> = {
  CREATED_BIZ: '새 현업 요구사항', CREATED_BA: '새 BA 요구사항', SUBMITTED: '제출', REJECTED: '반려', CONFIRMED: '확인완료',
  REVISION: '보완요청', LINKED: '연결 추가', IMPACT_RAISED: '영향확인 발생', IMPACT_CLEARED: '영향확인 처리',
}
const zero = Object.fromEntries(Object.keys(KINDS).map((k) => [k, 0])) as Record<Kind, number>
const KIM = { id: 3, name: '김현업' }
const b2 = { id: 12, type: 'BA_REQ', code: 'REQ-B-2', name: '마감' }
const h3 = { id: 13, type: 'BIZ_REQ', code: 'REQ-H-3', name: '한도' }
const pg = { id: 14, type: 'PROGRAM', code: 'PGM-2', name: '정산' }

const REPORT: WeeklyReport = {
  week: '2026-11-16',
  from: '2026-11-15T15:00:00Z',
  to: '2026-11-22T15:00:00Z',
  at: '2026-11-26T01:00:00Z',
  kinds: KINDS,
  biz: [{ id: GA, name: '현황 가' }, { id: NA, name: '현황 나' }],
  counts: [
    { kind: 'REJECTED', bizId: GA, count: 1 },
    { kind: 'LINKED', bizId: GA, count: 2 },
    { kind: 'LINKED', bizId: NA, count: 1 },
  ],
  totals: { ...zero, REJECTED: 1, LINKED: 2 },
  changes: [
    { kind: 'REJECTED', item: h3, bizId: GA, deleted: false, at: '2026-11-17T01:00:00Z', by: KIM, detail: null },
    { kind: 'LINKED', item: b2, bizId: GA, deleted: false, at: '2026-11-18T01:00:00Z', by: KIM, detail: 'REQ-H-2' },
    { kind: 'LINKED', item: pg, bizId: GA, deleted: true, at: '2026-11-18T02:00:00Z', by: null, detail: 'TBL-1' },
    { kind: 'LINKED', item: pg, bizId: NA, deleted: false, at: '2026-11-18T02:00:00Z', by: null, detail: 'TBL-1' },
  ],
  confirmWaiting: [{ item: b2, bizId: GA, since: '2026-11-10T01:00:00Z', by: KIM, note: '확인 대기: 김현업' }],
  impactWaiting: [{ item: pg, bizId: NA, since: '2026-11-18T02:00:00Z', by: null, note: '원인: TBL-1' }],
  confirmWaitingCount: 1,
  impactWaitingCount: 1,
  unrecorded: [{ kind: 'IMPACT_RAISED', since: '2026-11-20T01:00:00Z' }],
}

function Where() {
  const l = useLocation()
  return <p data-testid="where">{decodeURIComponent(l.pathname + l.search)}</p>
}

let read: MockInstance<typeof statusApi.weekly>

function open(url = '/status/weekly') {
  render(
    <MemoryRouter initialEntries={[url]}>
      <BizProvider>
        <Routes>
          <Route path="/status/weekly" element={<><WeeklyPage /><Where /></>} />
        </Routes>
      </BizProvider>
    </MemoryRouter>,
  )
}

const where = () => screen.getByTestId('where').textContent
/** Opens the 업무 picker and picks one. */
const pickBiz = (name: string) => {
  fireEvent.click(screen.getByRole('button', { name: /^업무: / }))
  fireEvent.click(within(screen.getByRole('dialog', { name: '업무 고르기' })).getByRole('button', { name }))
}

describe('WeeklyPage', () => {
  beforeEach(() => {
    vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
      if (path === '/api/projects') return [{ id: P, code: 'S', name: '현황' }]
      if (path === `/api/projects/${P}/biz`) return [{ id: GA, code: 'SA', name: '현황 가', active: true }, { id: NA, code: 'SB', name: '현황 나', active: true }]
      throw new Error(`unexpected GET ${path}`)
    })
    read = vi.spyOn(statusApi, 'weekly').mockImplementation(async (_p, week) => (week ? { ...REPORT, week } : REPORT))
  })
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it("counts the week's changes per 업무 with the totals, says what the record cannot count, and lists them per 업무", async () => {
    open()
    const counts = await screen.findByRole('table', { name: '주간 변경' })
    expect(read).toHaveBeenLastCalledWith(P, null, [])
    expect(screen.getByText('2026-11-16 (월) ~ 2026-11-22 (일)')).toBeTruthy()
    expect(within(counts).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['업무', ...Object.values(KINDS)])
    expect(within(counts).getByRole('link', { name: '현황 가 연결 추가 2' }).getAttribute('href')).toBe('#w-1-LINKED')
    expect(within(within(counts).getByRole('row', { name: /합계/ })).getByLabelText('합계 연결 추가').textContent).toBe('2')
    expect(screen.getByText('영향확인 발생은 11월 20일 10:00부터 셉니다.')).toBeTruthy()

    const ga = screen.getByRole('region', { name: '현황 가 변경' })
    const linked = within(ga).getByRole('table', { name: '현황 가 연결 추가' })
    expect(within(linked).getAllByRole('row').slice(1).map((r) => r.textContent)).toEqual([
      expect.stringContaining('PGM-2'), expect.stringContaining('REQ-B-2'),
    ])
    expect(within(linked).getByText(/삭제됨/)).toBeTruthy()
    expect(within(ga).getByRole('link', { name: 'REQ-H-3' }).getAttribute('href')).toBe('/items/13')
    expect(within(screen.getByRole('region', { name: '현황 나 변경' })).queryByRole('table', { name: '현황 나 반려' })).toBeNull()
  })

  it('says nothing of the record in a week the server finds counted in full', async () => {
    read.mockResolvedValue({ ...REPORT, unrecorded: [] })
    open()
    await screen.findByRole('table', { name: '주간 변경' })
    expect(screen.queryByText(/부터 셉니다/)).toBeNull()
  })

  it('names the 업무 without changes in one line', async () => {
    read.mockResolvedValue({ ...REPORT, changes: REPORT.changes.filter((c) => c.bizId === GA) })
    open()
    await screen.findByRole('region', { name: '현황 가 변경' })
    expect(screen.queryByRole('region', { name: '현황 나 변경' })).toBeNull()
    expect(screen.getByText('변경 없음: 현황 나')).toBeTruthy()
  })

  it('lists the 확인요청 and the 영향확인 waiting longest', async () => {
    open()
    const confirm = await screen.findByRole('table', { name: '확인요청 대기' })
    expect(within(confirm).getByRole('link', { name: 'REQ-B-2' }).getAttribute('href')).toBe('/items/12')
    expect(within(confirm).getByText('확인 대기: 김현업')).toBeTruthy()
    expect(within(confirm).getByText('16일')).toBeTruthy()
    expect(within(screen.getByRole('table', { name: '영향확인 대기' })).getByText('원인: TBL-1')).toBeTruthy()
  })

  it('says how many are waiting when it shows only the oldest, and 모두 보기 opens the BA 요구사항 at 확인요청', async () => {
    read.mockResolvedValue({ ...REPORT, confirmWaitingCount: 300, impactWaitingCount: 1 })
    open()
    const head = await screen.findByText('300건 중 오래된 1건')
    const all = within(head.closest('p')!).getByRole('link', { name: '모두 보기' })
    expect(all.getAttribute('href')).toBe(`/lists/BA_REQ?status=${encodeURIComponent('확인요청')}&biz=all`)
    expect(screen.queryByText(/1건 중 오래된/)).toBeNull()
  })

  it('moves week by week in the address, with its 업무; no week after this one', async () => {
    open('/status/weekly?biz=2')
    await screen.findByRole('table', { name: '주간 변경' })
    expect(read).toHaveBeenLastCalledWith(P, null, [NA])
    fireEvent.click(screen.getByRole('button', { name: '이전 주' }))
    expect(where()).toBe('/status/weekly?biz=2&week=2026-11-09')
    await waitFor(() => expect(read).toHaveBeenLastCalledWith(P, '2026-11-09', [NA]))
    fireEvent.click(await screen.findByRole('button', { name: '다음 주' }))
    await waitFor(() => expect(read).toHaveBeenLastCalledWith(P, '2026-11-16', [NA]))
    fireEvent.click(await screen.findByRole('button', { name: '다음 주' }))
    await waitFor(() => expect(read).toHaveBeenLastCalledWith(P, '2026-11-23', [NA]))
    await waitFor(() => expect(screen.getByRole('button', { name: '다음 주' }).hasAttribute('disabled')).toBe(true))
    pickBiz('현황 가')
    expect(where()).toBe('/status/weekly?week=2026-11-23&biz=1')
  })

  it('keeps the week picked when an 업무 is picked before the page has drawn that week', async () => {
    open('/status/weekly?biz=2')
    await screen.findByRole('table', { name: '주간 변경' })
    fireEvent.click(screen.getByRole('button', { name: '업무: 현황 나' }))
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: '이전 주' }))
      fireEvent.click(within(screen.getByRole('dialog', { name: '업무 고르기' })).getByRole('button', { name: '현황 가' }))
    })
    expect(where()).toBe('/status/weekly?week=2026-11-09&biz=1')
  })

  it('prints, and exports the week as one workbook', async () => {
    const print = vi.spyOn(platform, 'print').mockImplementation(() => {})
    const download = vi.spyOn(platform, 'download').mockImplementation(() => {})
    open('/status/weekly?biz=1')
    await screen.findByRole('table', { name: '주간 변경' })
    fireEvent.click(screen.getByRole('button', { name: '인쇄' }))
    expect(print).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: '엑셀 내보내기' }))
    expect(download).toHaveBeenCalledWith('/api/projects/7/status/weekly/export?week=2026-11-16&biz=1', '현황_주간보고_20261116.xlsx')
  })
})
