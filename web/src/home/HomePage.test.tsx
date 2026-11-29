import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '../api/http'
import type { ItemLabel } from '../api/types'
import * as metaModule from '../meta'
import { TEST_META } from '../panels/testing'
import { platform } from '../platform'
import type { MsgOf } from '../sync/SyncSocket'
import { AuthProvider } from '../auth/AuthContext'
import { BizProvider } from '../biz/BizContext'
import { homeApi, type Home, type HomeRow, type HomeSection, type SectionKey } from './api'
import { HomePage, HomeView } from './HomePage'

const P = 1
const AT = '2026-11-25T01:00:00Z'
const KIM = { id: 2, name: '김민준' }
const label = (id: number, type: string, code: string, name: string): ItemLabel => ({ id, type, code, name })
const row = (item: ItemLabel, over: Partial<HomeRow> = {}): HomeRow => ({ item, status: null, by: null, at: null, note: null, mark: null, ...over })
const section = (key: SectionKey, over: Partial<HomeSection> = {}): HomeSection => ({
  key, count: over.rows?.length ?? 0, rows: [], groups: [], recheck: [], ...over,
})

const BUSINESS: Home = {
  role: 'BUSINESS',
  guide: false,
  sections: [
    section('CONFIRM', { count: 12, rows: [row(label(7, 'BA_REQ', 'REQ-B-7', '증거금 계산'), { by: KIM, at: AT })] }),
    section('TO_ANSWER', { rows: [row(label(41, 'BIZ_REQ', 'REQ-H-41', '조회 기간'), { by: KIM, at: AT, note: '조회 기간은 몇 개월인가요?', thread: 77 })] }),
    section('REJECTED'),
    section('MY_REQS', {
      count: 3, groups: [{ type: 'BIZ_REQ', status: '작성중', count: 2 }, { type: 'BIZ_REQ', status: '반려', count: 1 }],
      rows: [row(label(40, 'BIZ_REQ', 'REQ-H-40', '한도 알림'), { status: '작성중', at: AT })],
    }),
    section('RECENT', { rows: [row(label(9, 'SCREEN', 'SCR-9', '주문'), { mark: 'PINNED', status: '작성중' }), row(label(10, 'SCREEN', 'SCR-10', '체결'))] }),
  ],
}

const BA: Home = {
  role: 'BA',
  guide: false,
  sections: [
    section('TO_ANALYZE', { rows: [row(label(3, 'BIZ_REQ', 'REQ-H-3', '한도 관리'), { status: '제출', by: { id: 4, name: '최현업' }, at: AT })] }),
    section('REVISION', { rows: [row(label(5, 'BA_REQ', 'REQ-B-5', '마감 처리'), { by: { id: 4, name: '최현업' }, at: AT, note: '금액 단위를 원으로' })] }),
    section('MY_REQUESTS', { rows: [row(label(6, 'BA_REQ', 'REQ-B-6', '정산'), { at: AT, note: '확인 대기: 최현업' })] }),
    section('RECHECK'),
    section('UNDOCUMENTED', { count: 3, rows: [row(label(20, 'SCREEN', 'SCR-20', '조회'))], groups: [{ type: 'SCREEN', status: null, count: 2 }, { type: 'PROGRAM', status: null, count: 1 }] }),
    section('RECENT'),
  ],
}

const DEV: Home = {
  role: 'DEV',
  guide: false,
  sections: [
    section('RECHECK', {
      count: 37,
      recheck: [{ source: label(12, 'TABLE', 'TBL-0012', '고객'), by: KIM, at: AT, count: 37, items: [label(30, 'PROGRAM', 'PGM-30', '조회')],
        summary: 'C0 길이: 없음 → 20' }],
    }),
    section('MY_ITEMS', {
      count: 4,
      rows: [row(label(30, 'PROGRAM', 'PGM-30', '조회'), { mark: 'NEW', by: KIM, at: AT, status: '작성중' }), row(label(31, 'PROGRAM', 'PGM-31', '저장'))],
      groups: [{ type: 'SCREEN', status: null, count: 1 }, { type: 'PROGRAM', status: null, count: 3 }],
    }),
    section('UNDOCUMENTED'),
    section('RECENT'),
  ],
}

const ADMIN: Home = { role: 'ADMIN', guide: false, sections: [section('FEEDBACK', { count: 2 }), ...BA.sections] }
const VIEWER: Home = {
  role: 'VIEWER',
  guide: false,
  sections: [section('RECENT'), section('REQ_TOTALS', { count: 4, groups: [{ type: 'BIZ_REQ', status: '작성중', count: 3 }, { type: 'BA_REQ', status: '작성중', count: 1 }] })],
}

class FakeSocket {
  private inbox = new Set<(m: MsgOf<'inbox'>) => void>()
  on(_t: 'inbox', h: (m: MsgOf<'inbox'>) => void): () => void {
    this.inbox.add(h)
    return () => void this.inbox.delete(h)
  }
  onState(): () => void {
    return () => {}
  }
  push(project: number, unread: number) {
    act(() => this.inbox.forEach((h) => h({ t: 'inbox', project, unread })))
  }
}

function Where() {
  const l = useLocation()
  return <p data-testid="at" data-state={JSON.stringify(l.state ?? null)}>{l.pathname + l.search}</p>
}

function mount(home: Home, at = '/', write?: ReactNode) {
  const get = vi.spyOn(homeApi, 'home').mockResolvedValue(home)
  const socket = new FakeSocket()
  render(
    <MemoryRouter initialEntries={[at]}>
      <HomeView projectId={P} socket={socket} write={write} />
      <Routes><Route path="*" element={<Where />} /></Routes>
    </MemoryRouter>,
  )
  return { get, socket }
}

const regions = () => screen.getAllByRole('region').map((r) => r.getAttribute('aria-label'))
const region = (name: string) => screen.getByRole('region', { name })

describe('HomeView', () => {
  beforeEach(() => {
    vi.spyOn(metaModule, 'loadMeta').mockResolvedValue(TEST_META)
    vi.spyOn(platform, 'notifyPermission').mockReturnValue('default')
  })
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('a 현업 reads 확인 대기, 답할 댓글, 반려, 내 요구사항 진행 and 최근 본 항목 in order, the empty ones folded into one line', async () => {
    mount(BUSINESS)
    await screen.findByRole('region', { name: '확인 대기' })
    expect(regions()).toEqual(['확인 대기', '답할 댓글', '내 요구사항 진행', '최근 본 항목', '할 일 없는 칸'])

    const answer = region('답할 댓글')
    expect(within(answer).getByRole('link', { name: /REQ-H-41/ }).getAttribute('href')).toBe('/items/41?tab=comments')
    expect(answer.textContent).toContain('김민준')
    expect(answer.textContent).toContain('조회 기간은 몇 개월인가요?')

    expect(region('할 일 없는 칸').textContent).toBe('없음: 반려된 내 요구사항')
    expect(within(region('할 일 없는 칸')).queryByRole('heading')).toBeNull()

    const confirm = region('확인 대기')
    expect(within(confirm).getByRole('heading', { name: /확인 대기/ }).textContent).toContain('12')
    expect(within(confirm).getByRole('link', { name: /REQ-B-7/ }).getAttribute('href')).toBe('/items/7')
    expect(confirm.textContent).toContain('김민준 요청')
    expect(within(confirm).getByRole('link', { name: '더 보기' }).getAttribute('href')).toBe('/?inbox=confirm')

    const mine = region('내 요구사항 진행')
    expect(within(mine).getByRole('link', { name: '작성중 2' }).getAttribute('href')).toBe('/lists/BIZ_REQ?mine=1&status=%EC%9E%91%EC%84%B1%EC%A4%91')
    expect(within(mine).getByRole('link', { name: '반려 1' })).toBeTruthy()
    expect(within(mine).getByRole('link', { name: '작성 계속' }).getAttribute('href')).toBe('/write/40')
    expect(within(mine).getByRole('link', { name: /REQ-H-40/ }).getAttribute('href')).toBe('/items/40')
    expect(within(mine).getByLabelText('상태').textContent, 'the status is the chip it is everywhere else').toBe('작성중')

    const recent = within(region('최근 본 항목')).getAllByRole('listitem')
    expect(recent.map((r) => r.textContent)).toEqual([expect.stringContaining('SCR-9'), expect.stringContaining('SCR-10')])
    expect(within(recent[0]).getByText('고정')).toBeTruthy()
  })

  it('past 500 요구사항 모두 보기 shows the 500 the home sent, then the next page of them on 더 보기', async () => {
    const mineRow = (id: number) => row(label(id, 'BIZ_REQ', `REQ-H-${id}`, `요구 ${id}`), {
      status: '작성중', at: AT,
      progress: { itemId: id, status: '작성중', submittedAt: null, statusAt: null, analyst: null, ba: [], rejection: null, changedAt: AT },
    })
    const rows = Array.from({ length: 500 }, (_, i) => mineRow(1000 + i))
    const page = vi.spyOn(homeApi, 'myRequirements').mockResolvedValue({ rows: [mineRow(1500), mineRow(1501), mineRow(1502)] })
    mount({ ...BUSINESS, sections: [section('MY_REQS', { count: 503, groups: [{ type: 'BIZ_REQ', status: '작성중', count: 503 }], rows })] })
    const mine = await screen.findByRole('region', { name: '내 요구사항 진행' })
    fireEvent.click(within(mine).getByRole('button', { name: '모두 보기 (503)' }))
    const shown = () => within(mine).getAllByRole('listitem').filter((li) => li.querySelector('.hrow'))
    expect(shown()).toHaveLength(500)
    fireEvent.click(within(mine).getByRole('button', { name: '3건 더 보기' }))
    await vi.waitFor(() => expect(shown()).toHaveLength(503))
    expect(page).toHaveBeenCalledWith(P, 500)
    expect(within(mine).queryByRole('button', { name: /더 보기/ })).toBeNull()
  })

  it('a 현업\'s 내 요구사항 진행 tells each 요구사항\'s 진행 줄, the first ten and then 모두 보기; its BA opens the item on 댓글, @-named', async () => {
    const analysing = (id: number): HomeRow => row(label(id, 'BIZ_REQ', `REQ-H-${id}`, `요구 ${id}`), {
      status: '분석중', at: AT, progress: {
        itemId: id, status: '분석중', submittedAt: '2026-11-20T01:00:00Z', statusAt: '2026-11-21T01:00:00Z',
        analyst: { user: { id: 3, name: 'd1ba006' }, since: '2026-11-21T01:00:00Z' },
        ba: [{ status: '작성중', count: 1 }, { status: '확인요청', count: 1 }], rejection: null, changedAt: AT,
      },
    })
    const draft = row(label(40, 'BIZ_REQ', 'REQ-H-40', '한도 알림'), {
      status: '작성중', at: AT,
      progress: { itemId: 40, status: '작성중', submittedAt: null, statusAt: null, analyst: null, ba: [], rejection: null, changedAt: AT },
    })
    const rows = [analysing(101), draft, ...Array.from({ length: 10 }, (_, i) => analysing(102 + i))]
    mount({ ...BUSINESS, sections: [section('MY_REQS', { count: 12, groups: [{ type: 'BIZ_REQ', status: '분석중', count: 11 }], rows })] })
    const mine = await screen.findByRole('region', { name: '내 요구사항 진행' })
    let items = within(mine).getAllByRole('listitem').filter((li) => li.querySelector('.hrow'))
    expect(items).toHaveLength(10)
    expect(within(items[0]).getByRole('group', { name: '진행 줄' }).textContent)
      .toBe('11/20 제출. d1ba006님이 11/21에 분석을 시작했습니다. BA 요구사항 2건 중 1건 확인 대기, 1건 작성중.')
    expect(within(items[1]).getByRole('group', { name: '진행 줄' }).textContent).toBe('아직 제출하지 않았습니다.')
    expect(within(items[1]).getByRole('link', { name: '작성 계속' }).getAttribute('href')).toBe('/write/40')
    expect(within(items[0]).queryByRole('link', { name: '작성 계속' })).toBeNull()

    fireEvent.click(within(mine).getByRole('button', { name: '모두 보기 (12)' }))
    items = within(mine).getAllByRole('listitem').filter((li) => li.querySelector('.hrow'))
    expect(items).toHaveLength(12)
    expect(document.activeElement).toBe(within(items[10]).getByRole('link', { name: /REQ-H-110/ }))

    fireEvent.click(within(within(items[0]).getByRole('group', { name: '진행 줄' })).getByRole('link', { name: 'd1ba006' }))
    expect(screen.getByTestId('at').textContent).toBe('/items/101')
    expect(JSON.parse(screen.getByTestId('at').dataset.state!)).toEqual({ comment: { field: null, key: 101, initial: '@[d1ba006](user:3) ' } })
  })

  it('the head carries the 요구사항 쓰기 it is given, before the rest', async () => {
    mount(BUSINESS, '/', <a href="/write">요구사항 쓰기</a>)
    await screen.findByRole('region', { name: '확인 대기' })
    const head = screen.getByRole('heading', { level: 2, name: '내 할 일' }).parentElement!
    expect(within(head).getByRole('link', { name: '요구사항 쓰기' })).toBeTruthy()
  })

  it('a BA reads 분석 대기, 보완요청 with its reason, 내 확인요청 with who still waits, and 문서화 미완료 by type', async () => {
    mount(BA)
    await screen.findByRole('region', { name: '분석 대기' })
    expect(regions()).toEqual(['분석 대기', '보완요청 받음', '내 확인요청', '필수 칸 빈 항목', '할 일 없는 칸'])
    expect(region('분석 대기').textContent).toContain('최현업 제출')
    expect(region('분석 대기').querySelector('.nmeta')?.textContent).toMatch(/^최현업 제출 · /)
    expect(region('보완요청 받음').textContent).toContain('금액 단위를 원으로')
    expect(region('내 확인요청').textContent).toContain('확인 대기: 최현업')
    const undocumented = region('필수 칸 빈 항목')
    expect(within(undocumented).getByRole('link', { name: '화면 2' }).getAttribute('href')).toBe('/lists/SCREEN?mine=1')
    expect(within(undocumented).getByRole('link', { name: '프로그램 1' }).getAttribute('href')).toBe('/lists/PROGRAM?mine=1')
    expect(within(region('보완요청 받음')).getByRole('link', { name: '더 보기' }).getAttribute('href')).toBe('/lists/BA_REQ?mine=1&status=%EB%B3%B4%EC%99%84%EC%9A%94%EC%B2%AD')
    expect(within(region('분석 대기')).getByRole('link', { name: '더 보기' }).getAttribute('href')).toBe('/lists/BIZ_REQ?status=%EC%A0%9C%EC%B6%9C')
    expect(region('할 일 없는 칸').textContent).toBe('없음: 영향확인 대기 · 최근 본 항목')
  })

  it('a developer reads 영향확인 대기 by source first, clears a source with 영향확인 완료, and sees a new assignment marked', async () => {
    const { get } = mount(DEV)
    const recheck = await screen.findByRole('region', { name: '영향확인 대기' })
    expect(regions()).toEqual(['영향확인 대기', '내 담당 항목', '할 일 없는 칸'])
    const group = within(recheck).getByRole('group', { name: 'TBL-0012 변경' })
    expect(group.textContent).toContain('내 항목 37개')
    expect(within(group).getByText('C0 길이: 없음 → 20'), 'what the change did, as the bell says it').toBeTruthy()

    const post = vi.spyOn(api, 'post').mockResolvedValue(undefined)
    get.mockResolvedValue({ ...DEV, sections: [section('RECHECK'), ...DEV.sections.slice(1)] })
    fireEvent.click(within(group).getByRole('button', { name: '37개 다 봤음 · 영향확인 완료' }))
    expect(post).toHaveBeenCalledWith('/api/impact/sources/12/ack')
    expect(await screen.findByText(/^없음: 영향확인 대기 · /)).toBeTruthy()

    const mine = region('내 담당 항목')
    expect(within(mine).getByRole('link', { name: '프로그램 3' }).getAttribute('href')).toBe('/lists/PROGRAM?mine=1')
    expect(within(mine).getByRole('link', { name: /PGM-30/ }).getAttribute('href'), 'a developer starts on 명세').toBe('/items/30/spec')
    expect(within(within(mine).getAllByRole('listitem').find((li) => li.textContent?.includes('PGM-30'))!).getByText('새로 지정')).toBeTruthy()
  })

  it('같은 내용 모두 확인 on a row says how many rows of that kind and of my items it confirms, then confirms them', async () => {
    const kind = 'TABLE:fields.length'
    const same = { rows: 3, items: 5 }
    const { get } = mount({ ...DEV, sections: [section('RECHECK', { count: 37, recheck: [{ ...DEV.sections[0].recheck![0], kind, same }] }), ...DEV.sections.slice(1)] })
    const group = within(await screen.findByRole('region', { name: '영향확인 대기' })).getByRole('group', { name: 'TBL-0012 변경' })
    fireEvent.click(within(group).getByRole('button', { name: 'TBL-0012 같은 내용 모두 확인' }))
    const dialog = screen.getByRole('alertdialog', { name: '같은 내용 모두 확인' })
    expect(dialog.textContent).toContain('같은 내용의 변경 3건을 모두 확인합니다. 내 항목 5개의 영향확인이 사라집니다.')

    const post = vi.spyOn(api, 'post').mockResolvedValue({ cleared: 5 })
    get.mockResolvedValue({ ...DEV, sections: [section('RECHECK'), ...DEV.sections.slice(1)] })
    fireEvent.click(within(dialog).getByRole('button', { name: '모두 확인' }))
    expect(post).toHaveBeenCalledWith('/api/items/12/impact/same/ack', { kind })
    expect(await screen.findByText(/^없음: 영향확인 대기 · /)).toBeTruthy()
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('a row whose kind no other row shares has no 같은 내용 모두 확인', async () => {
    mount({ ...DEV, sections: [section('RECHECK', { count: 37, recheck: [{ ...DEV.sections[0].recheck![0], kind: 'TABLE:name', same: { rows: 1, items: 37 } }] }),
      ...DEV.sections.slice(1)] })
    const group = within(await screen.findByRole('region', { name: '영향확인 대기' })).getByRole('group', { name: 'TBL-0012 변경' })
    expect(within(group).queryByRole('button', { name: /같은 내용 모두 확인/ })).toBeNull()
  })

  it('shows the first-login guide of the role above the sections until it is closed', async () => {
    const close = vi.spyOn(homeApi, 'closeGuide').mockResolvedValue(undefined)
    mount({ ...BUSINESS, guide: true })
    const card = await screen.findByRole('complementary', { name: '처음 안내' })
    expect(within(card).getByRole('heading').textContent).toBe('현업 사용 안내')
    expect(card.compareDocumentPosition(screen.getByRole('region', { name: '확인 대기' }))).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    fireEvent.click(within(card).getByRole('button', { name: '안내 닫기' }))
    expect(close).toHaveBeenCalledOnce()
    expect(screen.queryByRole('complementary', { name: '처음 안내' })).toBeNull()
    cleanup()

    mount(BUSINESS)
    await screen.findByRole('region', { name: '확인 대기' })
    expect(screen.queryByRole('complementary', { name: '처음 안내' })).toBeNull()
  })

  it('/#my-items, where an ASSIGNED note of several items leads, brings 내 담당 항목 into view once the home is drawn', async () => {
    const scrolled: Element[] = []
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this)
    }
    mount(DEV, '/#my-items')
    const mine = await screen.findByRole('region', { name: '내 담당 항목' })
    expect(mine.id).toBe('my-items')
    await vi.waitFor(() => expect(scrolled).toEqual([mine]))
  })

  it('an admin reads 현황 and the new 의견 first, then the BA sections with the empty ones folded into one line', async () => {
    mount(ADMIN)
    const line = await screen.findByRole('region', { name: '새 의견' })
    expect(regions()[0]).toBe('새 의견')
    expect(line.textContent).toContain('새 의견 2건')
    expect(within(line).getByRole('link', { name: '현황' }).getAttribute('href')).toBe('/status')
    expect(within(line).getByRole('link', { name: '주간 보고' }).getAttribute('href')).toBe('/status/weekly')
    expect(within(line).getByRole('link', { name: '의견' }).getAttribute('href')).toBe('/admin/feedback')
    expect(within(line).getByRole('link', { name: '사용 현황' }).getAttribute('href')).toBe('/admin/usage')
    expect(regions().slice(1)).toEqual(['분석 대기', '보완요청 받음', '내 확인요청', '필수 칸 빈 항목', '할 일 없는 칸'])
    expect(region('할 일 없는 칸').textContent).toBe('없음: 영향확인 대기 · 최근 본 항목')
  })

  it('a viewer reads 최근 본 항목 and the requirements by type and status', async () => {
    mount(VIEWER)
    const totals = await screen.findByRole('region', { name: '요구사항 현황' })
    expect(regions()).toEqual(['요구사항 현황', '할 일 없는 칸'])
    expect(within(totals).getByRole('link', { name: '현업 요구사항 작성중 3' }).getAttribute('href')).toBe('/lists/BIZ_REQ?status=%EC%9E%91%EC%84%B1%EC%A4%91')
    expect(within(totals).getByRole('link', { name: 'BA 요구사항 작성중 1' })).toBeTruthy()
  })

  it('reads again 0.3 s after inbox pushes of its project, once for a burst, and when the tab comes back into view', async () => {
    const { get, socket } = mount(BUSINESS)
    await screen.findByRole('region', { name: '확인 대기' })
    expect(get).toHaveBeenCalledTimes(1)
    vi.useFakeTimers()
    try {
      socket.push(2, 1)
      act(() => void vi.advanceTimersByTime(3000))
      expect(get).toHaveBeenCalledTimes(1)
      for (let i = 0; i < 5; i++) {
        socket.push(P, i)
        act(() => void vi.advanceTimersByTime(50))
      }
      expect(get).toHaveBeenCalledTimes(1)
      act(() => void vi.advanceTimersByTime(50))
      expect(get, 'the bell and 내 할 일 agree (D1)').toHaveBeenCalledTimes(2)
      act(() => void vi.advanceTimersByTime(3000))
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'))
      })
      expect(get).toHaveBeenCalledTimes(3)
    } finally {
      vi.useRealTimers()
    }
  })

  it('a push while the tab is hidden waits for it to come back into view', async () => {
    const { get, socket } = mount(BUSINESS)
    await screen.findByRole('region', { name: '확인 대기' })
    vi.useFakeTimers()
    const hidden = vi.spyOn(platform, 'pageHidden').mockReturnValue(true)
    try {
      socket.push(P, 1)
      act(() => void vi.advanceTimersByTime(5000))
      expect(get).toHaveBeenCalledTimes(1)
      hidden.mockReturnValue(false)
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'))
      })
      expect(get).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('HomePage', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('a PM lands on 현황', async () => {
    vi.spyOn(api, 'get').mockImplementation((async (path: string) => {
      if (path === '/api/auth/me') {
        return { id: 9, login: 'pm', displayName: '피엠', role: 'PM', roleLabel: 'PM', bizIds: [], mustChangePassword: false, capabilities: ['USAGE', 'TAKE_BASELINE', 'REGISTER_TEAM'] }
      }
      if (path === '/api/projects') return [{ id: P, code: 'P', name: '프로젝트' }]
      if (path === `/api/projects/${P}/biz`) return []
      throw new Error(path)
    }) as typeof api.get)
    render(
      <MemoryRouter initialEntries={['/']}>
        <AuthProvider>
          <BizProvider>
            <Routes>
              <Route index element={<HomePage />} />
              <Route path="/status" element={<p>현황 화면</p>} />
            </Routes>
          </BizProvider>
        </AuthProvider>
      </MemoryRouter>,
    )
    expect(await screen.findByText('현황 화면')).toBeTruthy()
  })
})
