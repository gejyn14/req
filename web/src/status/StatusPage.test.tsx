import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import { api } from '../api/http'
import { BizProvider } from '../biz/BizContext'
import * as lookups from '../lookups'
import * as metaModule from '../meta'
import { TEST_META } from '../panels/testing'
import { platform } from '../platform'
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
  documents: [
    { bizId: GA, type: 'SCREEN', items: 4, undocumented: 2, added: 1, changed: 1, kept: 2 },
    { bizId: NA, type: 'SCREEN', items: 5, undocumented: 5, added: 0, changed: 0, kept: 5 },
    { bizId: GA, type: 'PROGRAM', items: 2, undocumented: 1, added: 2, changed: 0, kept: 0 },
  ],
  reviews: [],
  gapLabels: { BIZ_WITHOUT_BA: 'BA 요구사항 없는 현업 요구사항', UNDOCUMENTED: '필수 칸 빈 항목', IMPACT: '영향확인 필요' },
  notApplicable: [],
  gapRules: { BIZ_WITHOUT_BA: 'BA 요구사항으로 이어지지 않은 현업 요구사항입니다.', UNDOCUMENTED: '필수 칸이 빈 항목입니다.', IMPACT: '다시 확인할 항목입니다.' },
  rules: [
    { type: 'SCREEN', fields: ['화면유형', '화면 내용'], document: false, biz: [{ bizId: NA, hidden: ['화면 내용'], added: [] }] },
    { type: 'PROGRAM', fields: [], document: false, biz: [] },
  ],
  sentences: {
    confirm: '확인율 = 확인완료 ÷ (확인요청 + 확인완료 + 보완요청). 작성중은 빼고 셉니다.',
    done: '완료율 = (전체 − 미완료) ÷ 전체.',
    origin: '구분: 신규는 새로 만드는 것, 변경은 BA 요구사항이나 IT 요건과 이어진 현행 항목, 현행은 이어지지 않은 현행 항목입니다.',
    notApplicable: '해당 없음: 사유와 함께 정해 누락에서 뺀 항목입니다. 요구사항이 필요 없는 신규 항목과 산출물이 필요 없는 IT 요건입니다. 합계에 넣지 않고 따로 셉니다.',
    review: '검토율 = 검토 완료 ÷ 현행 분석이 쓴 항목. 하위 항목(화면 IO 등)은 빼고 셉니다.',
    required: { SCREEN: '필수 칸(화면유형, 화면 내용) 중 하나라도 빈 항목이 미완료입니다.', PROGRAM: '필수 칸이 없어 모두 완료로 셉니다.' },
    biz: { SCREEN: { [NA]: '현황 나에서는 화면 내용 칸을 쓰지 않아 세지 않습니다.' } },
  },
  recordedSince: '2026-11-20',
  then: null,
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
/** Opens the 업무 picker and picks one, or 전체. */
const pickBiz = (name: string) => {
  fireEvent.click(screen.getByRole('button', { name: /^업무: / }))
  fireEvent.click(within(screen.getByRole('dialog', { name: '업무 고르기' })).getByRole('button', { name }))
}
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
    expect(read).toHaveBeenLastCalledWith(P, [], null, 8, null)
    expect(within(biz).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['업무', '작성중', '제출', '분석중', '반영완료', '반려', '합계'])
    expect(href('현황 가 현업 요구사항 제출 3')).toBe('/lists/BIZ_REQ?status=제출&biz=1')
    expect(href('업무 없음 현업 요구사항 작성중 2')).toBe('/lists/BIZ_REQ?status=작성중&biz=none')
    expect(href('합계 현업 요구사항 제출 4')).toBe('/lists/BIZ_REQ?status=제출&biz=all')
    expect(href('현황 가 현업 요구사항 합계 3')).toBe('/lists/BIZ_REQ?biz=1')
    expect(screen.queryByRole('link', { name: '현황 나 현업 요구사항 작성중 0' })).toBeNull()

    const ba = screen.getByRole('table', { name: 'BA 요구사항' })
    expect(within(ba).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['업무', '작성중', '확인요청', '확인완료', '보완요청', '합계', '확인율', '구현 진행'])
    expect(href('현황 가 BA 요구사항 보완요청 1')).toBe('/lists/BA_REQ?status=보완요청&biz=1')
    // 확인완료 2 over the 4 that left 작성중.
    expect(within(within(ba).getByRole('row', { name: /현황 가/ })).getByLabelText('현황 가 BA 요구사항 확인율').textContent).toBe('50%')
    expect(screen.getByText(/확인율 = 확인완료 ÷ \(확인요청 \+ 확인완료 \+ 보완요청\)\. 작성중은 빼고 셉니다\./)).toBeTruthy()
  })

  it('leads with 확인율 and each requirement type\'s total, then names the 업무 with none of a type in one line, 펼치기 showing their rows', async () => {
    open()
    const tiles = await screen.findByRole('list', { name: '요약' })
    expect(within(tiles).getAllByRole('listitem').map((t) => t.textContent)).toEqual([
      '확인율50%확인요청 1 · 확인완료 2', '현업 요구사항6작성중 2 · 제출 4', 'BA 요구사항8작성중 4 · 확인요청 1 · 확인완료 2 · 보완요청 1', 'IT 요건0아직 없음',
    ])
    expect(within(tiles).getByRole('link', { name: '현업 요구사항 6' }).getAttribute('href')).toBe('/lists/BIZ_REQ?biz=all')

    const ba = screen.getByRole('table', { name: 'BA 요구사항' })
    const rows = () => within(ba).getAllByRole('row').slice(1).map((r) => within(r).getByRole('rowheader').textContent)
    expect(rows()).toEqual(['현황 가', '합계'])
    expect(screen.getAllByText(/^항목 없는 업무/).map((p) => p.textContent)).toEqual([
      '항목 없는 업무 2: 현황 나 · 업무 없음 펼치기', '항목 없는 업무 3: 현황 가 · 현황 나 · 업무 없음 펼치기',
    ])
    const unfold = screen.getByRole('button', { name: 'BA 요구사항 항목 없는 업무 펼치기' })
    expect(unfold.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(unfold)
    expect(rows()).toEqual(['현황 가', '현황 나', '업무 없음', '합계'])
    expect(screen.getByRole('button', { name: 'BA 요구사항 항목 없는 업무 접기' }).getAttribute('aria-expanded')).toBe('true')
    expect(within(screen.getByRole('table', { name: '현업 요구사항' })).getAllByRole('row'), 'every 업무 has some').toHaveLength(5)
  })

  it('shows 검토율 of what a 현행 분석 wrote per 업무 and type, only once one has', async () => {
    open()
    await screen.findByRole('table', { name: '화면 문서화' })
    expect(screen.queryByRole('table', { name: '현행 분석 검토율' })).toBeNull()
    cleanup()
    read.mockResolvedValue({
      ...VIEW,
      reviews: [
        { bizId: GA, type: 'SCREEN', items: 4, reviewed: 1 },
        { bizId: GA, type: 'PROGRAM', items: 2, reviewed: 0 },
        { bizId: NA, type: 'SCREEN', items: 2, reviewed: 2 },
      ],
    })
    open()
    const t = await screen.findByRole('table', { name: '현행 분석 검토율' })
    expect(within(t).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['업무', '화면', '프로그램', '검토율'])
    expect(within(t).getAllByRole('rowheader').map((h) => h.textContent)).toEqual(['현황 가', '현황 나', '합계'])
    expect(screen.getByLabelText('현황 가 화면 검토').textContent).toBe('1 / 4 · 25%')
    expect(screen.getByLabelText('현황 나 프로그램 검토').textContent).toBe('–')
    expect(screen.getByLabelText('현황 가 검토율').textContent).toBe('17%')
    expect(screen.getByLabelText('합계 화면 검토').textContent).toBe('3 / 6 · 50%')
    expect(screen.getByLabelText('합계 검토율').textContent).toBe('38%')
    expect(screen.getByText(/검토율 = 검토 완료 ÷ 현행 분석이 쓴 항목\./)).toBeTruthy()
  })

  it('counts each 산출물 type\'s 문서화 per 업무: 전체, 미완료, 완료율 and 구분, each count opening its rows', async () => {
    open()
    const doc = await screen.findByRole('table', { name: '화면 문서화' })
    expect(within(doc).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['업무', '전체', '미완료', '완료율', '신규', '변경', '현행'])
    expect(href('현황 가 화면 전체 4')).toBe('/lists/SCREEN?biz=1')
    expect(href('현황 가 화면 미완료 2')).toBe('/lists/SCREEN?biz=1&gap=UNDOCUMENTED')
    expect(href('현황 가 화면 변경 1')).toBe('/lists/SCREEN?biz=1&origin=변경')
    expect(href('합계 화면 현행 7')).toBe('/lists/SCREEN?biz=all&origin=현행')
    expect(screen.getByLabelText('현황 가 화면 완료율').textContent).toBe('50%')
    expect(screen.getByLabelText('합계 화면 완료율').textContent).toBe('22%')

    // The rule under the table, and the 업무 whose template counts other fields marked.
    expect(screen.getByText(/필수 칸\(화면유형, 화면 내용\) 중 하나라도 빈 항목이 미완료입니다\./)).toBeTruthy()
    expect(screen.getByText('필수 칸 다름: 현황 나에서는 화면 내용 칸을 쓰지 않아 세지 않습니다.')).toBeTruthy()
    expect(within(within(doc).getByRole('row', { name: /현황 나/ })).getByText('필수 칸 다름')).toBeTruthy()
    expect(within(within(doc).getByRole('row', { name: /현황 가/ })).queryByText('필수 칸 다름')).toBeNull()

    const types = screen.getByRole('group', { name: '문서화 산출물 종류' })
    expect(within(types).getAllByRole('button').map((b) => [b.textContent, b.getAttribute('aria-pressed')]))
      .toEqual([['화면 22%', 'true'], ['프로그램 50%', 'false']])
    fireEvent.click(within(types).getByRole('button', { name: '프로그램 50%' }))
    expect(where()).toBe('/status?doc=PROGRAM')
    await screen.findByRole('table', { name: '프로그램 문서화' })
    expect(href('현황 가 프로그램 신규 2')).toBe('/lists/PROGRAM?biz=1&origin=신규')
    expect(screen.getByText(/필수 칸이 없어 모두 완료로 셉니다\./)).toBeTruthy()
  })

  it('counts one 누락 점검 list at a time, one number per type and 업무, each opening the list of that type and gap', async () => {
    open()
    // The first list with anything in it.
    const gaps = await screen.findByRole('table', { name: '누락 점검' })
    expect(within(gaps).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['업무', '화면', '프로그램', '합계'])
    expect(href('현황 가 필수 칸 빈 항목 화면 2')).toBe('/lists/SCREEN?biz=1&gap=UNDOCUMENTED')
    expect(href('합계 필수 칸 빈 항목 화면 7')).toBe('/lists/SCREEN?biz=all&gap=UNDOCUMENTED')
    expect(within(gaps).getByRole('row', { name: /현황 가/ }).lastElementChild?.textContent).toBe('3')
    expect(screen.getByText(/필수 칸이 빈 항목입니다\. 숫자를 누르면 그 항목 목록이 열립니다\./)).toBeTruthy()

    const lists = screen.getByRole('group', { name: '누락 점검 목록' })
    expect(within(lists).getAllByRole('button').map((b) => b.textContent))
      .toEqual(['BA 요구사항 없는 현업 요구사항 0', '필수 칸 빈 항목 8', '영향확인 필요 1'])
    fireEvent.click(within(lists).getByRole('button', { name: '영향확인 필요 1' }))
    expect(where()).toBe('/status?missing=IMPACT')
    const impact = await screen.findByRole('table', { name: '누락 점검' })
    expect(within(impact).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['업무', '프로그램', '합계'])
    expect(href('현황 나 영향확인 필요 프로그램 1')).toBe('/lists/PROGRAM?biz=2&gap=IMPACT')

    fireEvent.click(within(lists).getByRole('button', { name: 'BA 요구사항 없는 현업 요구사항 0' }))
    expect(await screen.findByText('BA 요구사항 없는 현업 요구사항 항목이 없습니다.')).toBeTruthy()
  })

  it('says when the record began, exports what it shows, and copies its address with the conditions', async () => {
    const download = vi.spyOn(platform, 'download').mockImplementation(() => {})
    const clip = vi.spyOn(platform, 'writeClipboardText').mockResolvedValue()
    open('/status?biz=1&doc=PROGRAM')
    await screen.findByRole('table', { name: '프로그램 문서화' })
    expect(screen.getByLabelText('기록 시작').textContent).toBe('기록 시작: 2026-11-20')

    fireEvent.click(screen.getByRole('button', { name: '엑셀 내보내기' }))
    expect(download).toHaveBeenCalledWith(`/api/projects/${P}/status/export?biz=1`, '현황_현황_20261126.xlsx')

    fireEvent.click(screen.getByRole('button', { name: '링크 복사' }))
    expect(clip).toHaveBeenCalledWith(`${window.location.origin}/status?biz=1&doc=PROGRAM`)
    expect(await screen.findByText('복사했습니다.')).toBeTruthy()
  })

  it('shows each 업무\'s 해당 없음 beside the 요구사항 없는 신규 항목 합계, outside it, opening the 추적표 list with why', async () => {
    read.mockResolvedValue({
      ...VIEW,
      gaps: [...VIEW.gaps, { gap: 'NEW_WITHOUT_REQ', bizId: GA, type: 'SCREEN', count: 4 }],
      gapLabels: { BIZ_WITHOUT_BA: 'BA 요구사항 없는 현업 요구사항', NEW_WITHOUT_REQ: '요구사항 없는 신규 항목', UNDOCUMENTED: '필수 칸 빈 항목' },
      gapRules: { ...VIEW.gapRules, NEW_WITHOUT_REQ: '어느 요구사항에도 이어지지 않은 신규 산출물입니다.' },
      notApplicable: [{ gap: 'NEW_WITHOUT_REQ', bizId: GA, count: 50 }, { gap: 'NEW_WITHOUT_REQ', bizId: NA, count: 2 }],
    })
    open('/status?system=30&missing=NEW_WITHOUT_REQ')
    const gaps = await screen.findByRole('table', { name: '누락 점검' })
    expect(within(gaps).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['업무', '화면', '합계', '해당 없음'])
    const cells = (name: RegExp) => within(within(gaps).getByRole('row', { name })).getAllByRole('cell').map((c) => c.textContent)
    expect(cells(/현황 가/)).toEqual(['4', '4', '50'])
    expect(href('현황 가 해당 없음 50')).toBe('/trace-matrix?tab=gaps&gap=NEW_WITHOUT_REQ&na=1&biz=1&system=30')
    // 현황 나 has no 누락 of the kind left, only what was set aside.
    expect(cells(/현황 나/)).toEqual(['0', '0', '2'])
    expect(href('현황 나 해당 없음 2')).toBe('/trace-matrix?tab=gaps&gap=NEW_WITHOUT_REQ&na=1&biz=2&system=30')
    expect(cells(/^합계/)).toEqual(['4', '4', '52'])
    expect(href('합계 해당 없음 52')).toBe('/trace-matrix?tab=gaps&gap=NEW_WITHOUT_REQ&na=1&system=30')
    expect(cells(/업무 없음/)).toEqual(['0', '0', '0'])
    expect(screen.getByText(/해당 없음: 사유와 함께 정해 누락에서 뺀 항목입니다\. 요구사항이 필요 없는 신규 항목과 산출물이 필요 없는 IT 요건입니다\. 합계에 넣지 않고 따로 셉니다\. 해당 없음 수를 누르면 요구사항추적표에서 사유를 봅니다\./))
      .toBeTruthy()
    // the picker says how many were set aside before the list is opened; a list that sets none aside says nothing of it
    const picker = screen.getByRole('group', { name: '누락 점검 목록' })
    expect(within(picker).getByRole('button', { name: /^요구사항 없는 신규 항목 / }).textContent).toBe('요구사항 없는 신규 항목 4 해당 없음 52')
    expect(within(picker).getByRole('button', { name: /^필수 칸 빈 항목 / }).textContent).toBe('필수 칸 빈 항목 8')
  })

  it('keeps the 요구사항 없는 신규 항목 table while only 해당 없음 is left in it, and no 해당 없음 column on the other lists', async () => {
    read.mockResolvedValue({
      ...VIEW,
      gapLabels: { NEW_WITHOUT_REQ: '요구사항 없는 신규 항목', UNDOCUMENTED: '필수 칸 빈 항목' },
      gapRules: { ...VIEW.gapRules, NEW_WITHOUT_REQ: '어느 요구사항에도 이어지지 않은 신규 산출물입니다.' },
      notApplicable: [{ gap: 'NEW_WITHOUT_REQ', bizId: GA, count: 3 }, { gap: 'IT_WITHOUT_DELIVERABLE', bizId: GA, count: 9 }],
    })
    open('/status?missing=NEW_WITHOUT_REQ')
    const gaps = await screen.findByRole('table', { name: '누락 점검' })
    expect(within(gaps).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['업무', '합계', '해당 없음'])
    expect(href('현황 가 해당 없음 3')).toBe('/trace-matrix?tab=gaps&gap=NEW_WITHOUT_REQ&na=1&biz=1')

    fireEvent.click(within(screen.getByRole('group', { name: '누락 점검 목록' })).getByRole('button', { name: '필수 칸 빈 항목 8' }))
    await waitFor(() => expect(within(screen.getByRole('table', { name: '누락 점검' })).getAllByRole('columnheader').map((h) => h.textContent))
      .toEqual(['업무', '화면', '프로그램', '합계']))
  })

  it('counts IT 요건 by 업무 and status beside the 현업 and BA 요구사항, each count opening its list, and sums its 구현 진행', async () => {
    read.mockResolvedValue({
      ...VIEW,
      statuses: [...VIEW.statuses, { bizId: GA, type: 'IT_REQ', status: '작성중', count: 2 }, { bizId: GA, type: 'IT_REQ', status: '확정', count: 5 },
        { bizId: NA, type: 'IT_REQ', status: '검토중', count: 1 }],
      builds: [{ bizId: GA, type: 'IT_REQ', done: 3, total: 4, items: 2 }, { bizId: NA, type: 'IT_REQ', done: 0, total: 1, items: 1 },
        { bizId: GA, type: 'BA_REQ', done: 1, total: 1, items: 1 }],
    })
    open()
    const it = await screen.findByRole('table', { name: 'IT 요건' })
    expect(within(it).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['업무', '작성중', '검토중', '확정', '합계', '구현 진행'])
    expect(within(it).getByRole('columnheader', { name: '구현 진행' }).getAttribute('title')).toContain('작성완료')
    const cells = (name: RegExp) => within(within(it).getByRole('row', { name })).getAllByRole('cell').map((c) => c.textContent)
    expect(cells(/현황 가/)).toEqual(['2', '0', '5', '7', '3/4'])
    expect(cells(/^합계/)).toEqual(['2', '1', '5', '8', '3/5'])
    fireEvent.click(screen.getByRole('button', { name: 'IT 요건 항목 없는 업무 펼치기' }))
    expect(cells(/업무 없음/)).toEqual(['0', '0', '0', '0', '–'])
    expect(href('현황 가 IT 요건 확정 5')).toBe('/lists/IT_REQ?status=확정&biz=1')
    expect(href('합계 IT 요건 합계 8')).toBe('/lists/IT_REQ?biz=all')
  })

  it('shows each 업무\'s 해당 없음 beside 산출물 없는 IT 요건, apart from the 신규 항목\'s, opening its own 추적표 list', async () => {
    read.mockResolvedValue({
      ...VIEW,
      gaps: [...VIEW.gaps, { gap: 'IT_WITHOUT_DELIVERABLE', bizId: GA, type: 'IT_REQ', count: 3 }],
      gapLabels: { BIZ_WITHOUT_BA: 'BA 요구사항 없는 현업 요구사항', IT_WITHOUT_DELIVERABLE: '산출물 없는 IT 요건', NEW_WITHOUT_REQ: '요구사항 없는 신규 항목' },
      gapRules: { ...VIEW.gapRules, IT_WITHOUT_DELIVERABLE: '반영 항목이 하나도 없는 IT 요건입니다.', NEW_WITHOUT_REQ: '신규 산출물입니다.' },
      notApplicable: [{ gap: 'NEW_WITHOUT_REQ', bizId: GA, count: 50 }, { gap: 'IT_WITHOUT_DELIVERABLE', bizId: GA, count: 1 }],
    })
    open('/status?missing=IT_WITHOUT_DELIVERABLE')
    const gaps = await screen.findByRole('table', { name: '누락 점검' })
    expect(within(gaps).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['업무', 'IT 요건', '합계', '해당 없음'])
    const cells = (name: RegExp) => within(within(gaps).getByRole('row', { name })).getAllByRole('cell').map((c) => c.textContent)
    expect(cells(/현황 가/)).toEqual(['3', '3', '1'])
    expect(href('현황 가 해당 없음 1')).toBe('/trace-matrix?tab=gaps&gap=IT_WITHOUT_DELIVERABLE&na=1&biz=1')
    expect(href('현황 가 산출물 없는 IT 요건 IT 요건 3')).toBe('/lists/IT_REQ?biz=1&gap=IT_WITHOUT_DELIVERABLE')
  })

  it('keeps its filters in the address, and the counts it opens carry them', async () => {
    open('/status?biz=1')
    await screen.findByRole('table', { name: '현업 요구사항' })
    expect(read).toHaveBeenLastCalledWith(P, [GA], null, 8, null)
    expect(await screen.findByRole('button', { name: '업무: 현황 가' })).toBeTruthy()

    pickBiz('현황 나')
    expect(where()).toBe('/status?biz=2')
    await waitFor(() => expect(read).toHaveBeenLastCalledWith(P, [NA], null, 8, null))

    fireEvent.change(await screen.findByRole('combobox', { name: '현행 시스템' }), { target: { value: '30' } })
    fireEvent.change(screen.getByRole('combobox', { name: '기간' }), { target: { value: '12' } })
    expect(where()).toBe('/status?biz=2&system=30&weeks=12')
    await waitFor(() => expect(read).toHaveBeenLastCalledWith(P, [NA], 30, 12, null))
    expect(href('합계 현업 요구사항 제출 4')).toBe('/lists/BIZ_REQ?status=제출&biz=2&system=30')

    pickBiz('전체')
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

  describe('비교 기준', () => {
    /** 지난주: 현황 가 had 1 제출, 3 화면 미완료 of 4 and 확인완료 1 of 4 past 작성중; 현황 나 had no 화면. */
    const THEN: NonNullable<StatusView['then']> = {
      label: '지난주', day: '2026-11-19', baselineId: null, takenAt: '2026-11-18T15:05:00Z', biz: null, missing: null,
      numbers: {
        statuses: [
          { bizId: GA, type: 'BIZ_REQ', status: '제출', count: 1 },
          { bizId: GA, type: 'BA_REQ', status: '확인요청', count: 3 },
          { bizId: GA, type: 'BA_REQ', status: '확인완료', count: 1 },
        ],
        gaps: [{ gap: 'UNDOCUMENTED', bizId: GA, type: 'SCREEN', count: 3 }],
        notApplicable: [],
        documents: [{ bizId: GA, type: 'SCREEN', items: 4, undocumented: 3, added: 1, changed: 1, kept: 2 }],
        reviews: null,
      },
    }
    const was = (row: HTMLElement, label: string) => within(row).getByLabelText(label).querySelector('.sthen')?.textContent
    const tableRow = (table: string, row: RegExp) => within(screen.getByRole('table', { name: table })).getByRole('row', { name: row })

    it('keeps the 업무 chosen when a 비교 기준 is picked before the page has drawn that 업무', async () => {
      read.mockResolvedValue({ ...VIEW, then: THEN })
      open('/status')
      await screen.findByRole('table', { name: '화면 문서화' })
      // The router commits a navigation in a transition: a second choice can come before the page renders the first.
      fireEvent.click(await screen.findByRole('button', { name: /^업무: / }))
      act(() => {
        fireEvent.click(within(screen.getByRole('dialog', { name: '업무 고르기' })).getByRole('button', { name: '현황 가' }))
        fireEvent.change(screen.getByRole('combobox', { name: '비교 기준' }), { target: { value: 'week' } })
      })
      await waitFor(() => expect(screen.getByTestId('where').textContent).toBe(`/status?biz=${GA}&compare=week`))
      expect(read).toHaveBeenLastCalledWith(P, [GA], null, 8, 'week')
    })

    it('sets every number beside 지난주: 지금, then 그때 and 증감 under it, and exports the same', async () => {
      const download = vi.spyOn(platform, 'download').mockImplementation(() => {})
      read.mockResolvedValue({ ...VIEW, then: THEN })
      open('/status?compare=week')
      await screen.findByRole('table', { name: '화면 문서화' })
      expect(read).toHaveBeenLastCalledWith(P, [], null, 8, 'week')
      expect(screen.getByRole('combobox', { name: '비교 기준' })).toHaveProperty('value', 'week')
      expect(screen.getByLabelText('비교 기준 설명').textContent).toBe('비교 기준: 지난주 (2026-11-19 기록). 숫자 아래 줄은 그때 숫자와 증감입니다. 그때와 지금이 모두 0이면 비워 둡니다.')

      const ga = tableRow('현업 요구사항', /^현황 가/)
      expect(within(ga).getByRole('link', { name: '현황 가 현업 요구사항 제출 3' })).toBeTruthy()
      expect(was(ga, '현황 가 현업 요구사항 제출')).toBe('1 · +2')
      expect(was(tableRow('BA 요구사항', /^현황 가/), '현황 가 BA 요구사항 확인율')).toBe('25% · +25%p')
      const screens = tableRow('화면 문서화', /^현황 가/)
      expect(was(screens, '현황 가 화면 미완료')).toBe('3 · −1')
      expect(within(screens).getByLabelText('현황 가 화면 완료율').firstChild?.textContent).toBe('50%')
      expect(was(screens, '현황 가 화면 완료율')).toBe('25% · +25%p')
      expect(was(tableRow('화면 문서화', /^현황 나/), '현황 나 화면 전체')).toBe('0 · +5')
      expect(was(tableRow('현업 요구사항', /^합계/), '합계 현업 요구사항 합계')).toBe('1 · +5')
      // 0 then and 0 now: nothing under the number
      expect(within(ga).getByLabelText('현황 가 현업 요구사항 반려').textContent).toBe('0')
      expect(was(ga, '현황 가 현업 요구사항 반려')).toBeUndefined()

      fireEvent.click(screen.getByRole('button', { name: '엑셀 내보내기' }))
      expect(download).toHaveBeenCalledWith(`/api/projects/${P}/status/export?compare=week`, '현황_현황_20261126.xlsx')
    })

    it('says 기록 없음, never 0, where the point kept no record: a row a 기준선 left out, 합계 over it, or no record at all', async () => {
      read.mockResolvedValue({ ...VIEW, then: { ...THEN, label: '현행 확정 업무 가', baselineId: 5, biz: [GA] } })
      open('/status?compare=baseline-5')
      await screen.findByRole('table', { name: '화면 문서화' })
      expect(was(tableRow('화면 문서화', /^현황 가/), '현황 가 화면 미완료')).toBe('3 · −1')
      expect(was(tableRow('화면 문서화', /^현황 나/), '현황 나 화면 미완료')).toBe('기록 없음')
      expect(was(tableRow('화면 문서화', /^합계/), '합계 화면 미완료')).toBe('기록 없음')
      cleanup()

      read.mockResolvedValue({ ...VIEW, then: { ...THEN, label: '2026-11-21', day: '2026-11-21', takenAt: null, numbers: null, missing: '그날의 기록이 없습니다.' } })
      open('/status?compare=2026-11-21')
      await screen.findByRole('table', { name: '화면 문서화' })
      expect(screen.getByLabelText('비교 기준 설명').textContent).toBe('비교 기준: 2026-11-21. 그날의 기록이 없습니다.')
      expect(was(tableRow('현업 요구사항', /^현황 가/), '현황 가 현업 요구사항 제출')).toBe('기록 없음')
      expect(screen.getByLabelText('비교 날짜')).toHaveProperty('value', '2026-11-21')
    })

    it('picks 지난주, a day or a 기준선, and keeps the choice in the address', async () => {
      vi.mocked(api.get).mockImplementation(async (path: string) => {
        if (path === '/api/projects') return [{ id: P, code: 'S', name: '현황' }]
        if (path === `/api/projects/${P}/biz`) return [{ id: GA, code: 'SA', name: '현황 가', active: true }]
        if (path === `/api/projects/${P}/baselines`) {
          return [{ id: 5, name: '현행 확정 가', stage: { id: 1, name: '현행 확정' }, biz: [{ id: GA, name: '현황 가' }], createdBy: { id: 1, name: 'PM' },
            createdAt: '2026-11-20T01:00:00Z', itemCount: 10, linkCount: 2, documentCount: 1 }]
        }
        throw new Error(`unexpected GET ${path}`)
      })
      open()
      const picker = await screen.findByRole('combobox', { name: '비교 기준' })
      expect(picker).toHaveProperty('value', '')
      expect(screen.queryByLabelText('비교 기준 설명')).toBeNull()

      fireEvent.change(picker, { target: { value: 'week' } })
      expect(where()).toBe('/status?compare=week')
      await waitFor(() => expect(read).toHaveBeenLastCalledWith(P, [], null, 8, 'week'))

      await screen.findByRole('option', { name: /현행 확정 가 · 현행 확정/ })
      fireEvent.change(picker, { target: { value: 'baseline-5' } })
      expect(where()).toBe('/status?compare=baseline-5')

      fireEvent.change(picker, { target: { value: 'day' } })
      const day = screen.getByLabelText('비교 날짜')
      fireEvent.change(day, { target: { value: '2026-11-20' } })
      expect(where()).toBe('/status?compare=2026-11-20')

      fireEvent.change(picker, { target: { value: '' } })
      expect(where()).toBe('/status')
    })
  })
})
