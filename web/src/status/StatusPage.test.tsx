import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import { api } from '../api/http'
import { BizProvider } from '../biz/BizContext'
import * as lookups from '../lookups'
import * as metaModule from '../meta'
import { TEST_META } from '../panels/testing'
import { statusApi, type StatusView } from './api'
import { StatusPage } from './StatusPage'

const P = 7
const GA = 1
const NA = 2

const META = {
  ...TEST_META,
  itemTypes: TEST_META.itemTypes.map((t) => t.code === 'BIZ_REQ'
    ? { ...t, defaultStatuses: ['작성중', '제출', '분석중', '반영완료', '반려'] }
    : t.code === 'BA_REQ' ? { ...t, defaultStatuses: ['작성중', '확인요청', '확인완료', '보완요청'] } : t),
}

const VIEW: StatusView = {
  at: '2026-11-26T01:00:00Z',
  biz: [{ id: GA, name: '현황 가' }, { id: NA, name: '현황 나' }, { id: null, name: '업무 없음' }],
  statuses: [
    { bizId: GA, type: 'BIZ_REQ', status: '제출', count: 3 },
    { bizId: NA, type: 'BIZ_REQ', status: '제출', count: 1 },
    { bizId: GA, type: 'BA_REQ', status: '작성중', count: 4 },
    { bizId: GA, type: 'BA_REQ', status: '확인요청', count: 1 },
    { bizId: GA, type: 'BA_REQ', status: '확인완료', count: 2 },
    { bizId: GA, type: 'BA_REQ', status: '보완요청', count: 1 },
    { bizId: null, type: 'BIZ_REQ', status: '작성중', count: 2 },
  ],
  gaps: [
    { gap: 'UNDOCUMENTED', bizId: GA, type: 'SCREEN', count: 2 },
    { gap: 'UNDOCUMENTED', bizId: GA, type: 'PROGRAM', count: 1 },
    { gap: 'UNDOCUMENTED', bizId: NA, type: 'SCREEN', count: 5 },
    { gap: 'IMPACT', bizId: NA, type: 'PROGRAM', count: 1 },
  ],
  gapLabels: { BIZ_WITHOUT_BA: 'BA 요구사항 없는 현업 요구사항', UNDOCUMENTED: '문서화 미완료', IMPACT: '영향확인 필요' },
  notApplicable: [],
  trend: [
    { monday: '2026-11-16', created: 4, submitted: 2, confirmed: 0 },
    { monday: '2026-11-23', created: 1, submitted: 0, confirmed: 2 },
  ],
}

function Where() {
  const l = useLocation()
  return <p data-testid="where">{decodeURIComponent(l.pathname + l.search)}</p>
}

let read: MockInstance<typeof statusApi.status>

function open(url = '/status') {
  render(
    <MemoryRouter initialEntries={[url]}>
      <BizProvider>
        <Routes>
          <Route path="/status" element={<><StatusPage /><Where /></>} />
          <Route path="*" element={<Where />} />
        </Routes>
      </BizProvider>
    </MemoryRouter>,
  )
}

const where = () => screen.getByTestId('where').textContent
const href = (name: string) => decodeURIComponent(screen.getByRole('link', { name }).getAttribute('href') ?? '')

describe('StatusPage', () => {
  beforeEach(() => {
    vi.spyOn(metaModule, 'loadMeta').mockResolvedValue(META)
    vi.spyOn(lookups, 'loadSystems').mockResolvedValue([{ id: 30, name: '현행 가', sortKey: '1' }, { id: 31, name: '현행 나', sortKey: '2' }])
    vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
      if (path === '/api/projects') return [{ id: P, code: 'S', name: '현황' }]
      if (path === `/api/projects/${P}/biz`) return [{ id: GA, code: 'SA', name: '현황 가', active: true }, { id: NA, code: 'SB', name: '현황 나', active: true }]
      throw new Error(`unexpected GET ${path}`)
    })
    read = vi.spyOn(statusApi, 'status').mockResolvedValue(VIEW)
  })
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('counts each requirement type by status per 업무, every count opening its list with 내 것만 off', async () => {
    open()
    const biz = await screen.findByRole('table', { name: '현업 요구사항' })
    expect(read).toHaveBeenLastCalledWith(P, [], null, 8)
    expect(within(biz).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['업무', '작성중', '제출', '분석중', '반영완료', '반려', '합계'])
    expect(href('현황 가 현업 요구사항 제출 3')).toBe('/lists/BIZ_REQ?status=제출&biz=1')
    expect(href('업무 없음 현업 요구사항 작성중 2')).toBe('/lists/BIZ_REQ?status=작성중&biz=none')
    expect(href('합계 현업 요구사항 제출 4')).toBe('/lists/BIZ_REQ?status=제출&biz=all')
    expect(href('현황 가 현업 요구사항 합계 3')).toBe('/lists/BIZ_REQ?biz=1')
    expect(screen.queryByRole('link', { name: '현황 나 현업 요구사항 작성중 0' })).toBeNull()

    const ba = screen.getByRole('table', { name: 'BA 요구사항' })
    expect(within(ba).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['업무', '작성중', '확인요청', '확인완료', '보완요청', '합계', '확인율'])
    expect(href('현황 가 BA 요구사항 보완요청 1')).toBe('/lists/BA_REQ?status=보완요청&biz=1')
    // 확인완료 2 over the 4 that left 작성중.
    expect(within(within(ba).getByRole('row', { name: /현황 가/ })).getByLabelText('확인율').textContent).toBe('50%')
  })

  it('counts each 누락 점검 list by 업무 and type, each count opening the list of that type and gap', async () => {
    open()
    const gaps = await screen.findByRole('table', { name: '누락 점검' })
    expect(within(gaps).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['업무', 'BA 요구사항 없는 현업 요구사항', '문서화 미완료', '영향확인 필요'])
    expect(href('현황 가 문서화 미완료 화면 2')).toBe('/lists/SCREEN?biz=1&gap=UNDOCUMENTED')
    expect(href('합계 문서화 미완료 화면 7')).toBe('/lists/SCREEN?biz=all&gap=UNDOCUMENTED')
    expect(href('현황 나 영향확인 필요 프로그램 1')).toBe('/lists/PROGRAM?biz=2&gap=IMPACT')
  })

  it('shows 해당 없음 beside the 요구사항 없는 신규 항목 counts, opening the 추적표 list with why each was set aside', async () => {
    read.mockResolvedValue({
      ...VIEW,
      gaps: [...VIEW.gaps, { gap: 'NEW_WITHOUT_REQ', bizId: GA, type: 'SCREEN', count: 4 }],
      gapLabels: { BIZ_WITHOUT_BA: 'BA 요구사항 없는 현업 요구사항', NEW_WITHOUT_REQ: '요구사항 없는 신규 항목', UNDOCUMENTED: '문서화 미완료' },
      notApplicable: [{ bizId: GA, count: 50 }, { bizId: NA, count: 2 }],
    })
    open('/status?system=30')
    const gaps = await screen.findByRole('table', { name: '누락 점검' })
    const ga = within(gaps).getByRole('row', { name: /현황 가/ })
    expect(within(ga).getAllByRole('cell')[1].textContent).toBe('화면 4해당 없음 50')
    expect(href('현황 가 해당 없음 50')).toBe('/trace-matrix?tab=gaps&gap=NEW_WITHOUT_REQ&na=1&biz=1&system=30')
    // 현황 나 has no 누락 of the kind left, only what was set aside.
    expect(href('현황 나 해당 없음 2')).toBe('/trace-matrix?tab=gaps&gap=NEW_WITHOUT_REQ&na=1&biz=2&system=30')
    expect(href('합계 해당 없음 52')).toBe('/trace-matrix?tab=gaps&gap=NEW_WITHOUT_REQ&na=1&system=30')
    expect(within(within(gaps).getByRole('row', { name: /업무 없음/ })).getAllByRole('cell')[1].textContent).toBe('0')
  })

  it('keeps its filters in the address, and the counts it opens carry them', async () => {
    open('/status?biz=1')
    await screen.findByRole('table', { name: '현업 요구사항' })
    expect(read).toHaveBeenLastCalledWith(P, [GA], null, 8)
    expect(screen.getByRole('button', { name: '현황 가' }).getAttribute('aria-pressed')).toBe('true')

    fireEvent.click(screen.getByRole('button', { name: '현황 나' }))
    expect(where()).toBe('/status?biz=1&biz=2')
    await waitFor(() => expect(read).toHaveBeenLastCalledWith(P, [GA, NA], null, 8))

    fireEvent.change(await screen.findByRole('combobox', { name: '현행 시스템' }), { target: { value: '30' } })
    fireEvent.change(screen.getByRole('combobox', { name: '기간' }), { target: { value: '12' } })
    expect(where()).toBe('/status?biz=1&biz=2&system=30&weeks=12')
    await waitFor(() => expect(read).toHaveBeenLastCalledWith(P, [GA, NA], 30, 12))
    expect(href('합계 현업 요구사항 제출 4')).toBe('/lists/BIZ_REQ?status=제출&biz=1&biz=2&system=30')

    fireEvent.click(screen.getByRole('button', { name: '전체' }))
    expect(where()).toBe('/status?system=30&weeks=12')
  })

  it('asks for a 현행 시스템 only when the project has two or more, or the address already names one', async () => {
    vi.mocked(lookups.loadSystems).mockResolvedValue([{ id: 30, name: '현행 가', sortKey: '1' }])
    open()
    await screen.findByRole('table', { name: '현업 요구사항' })
    await act(async () => {})
    expect(screen.queryByRole('combobox', { name: '현행 시스템' })).toBeNull()
    cleanup()

    open('/status?system=30')
    const named = await screen.findByRole('combobox', { name: '현행 시스템' })
    await waitFor(() => expect(named).toHaveProperty('value', '30'))
  })

  it('draws the trend per week, each week opening its 주간 보고', async () => {
    open('/status?biz=2')
    const trend = await screen.findByRole('list', { name: '주별 추이' })
    const weeks = within(trend).getAllByRole('listitem')
    expect(weeks).toHaveLength(2)
    expect(within(weeks[0]).getByRole('link').getAttribute('href')).toBe('/status/weekly?week=2026-11-16&biz=2')
    expect(within(weeks[0]).getByLabelText('생성 4')).toBeTruthy()
    expect(within(weeks[1]).getByLabelText('확인완료 2')).toBeTruthy()
    expect(within(weeks[1]).getByRole('link').textContent).toContain('이번 주')
    expect(href('주간 보고')).toBe('/status/weekly?biz=2')
  })
})
