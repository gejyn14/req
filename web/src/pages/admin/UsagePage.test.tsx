import { cleanup, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '../../api/http'
import { BizProvider } from '../../biz/BizContext'
import * as metaModule from '../../meta'
import { seoulText } from '../../time'
import type { UsageView } from './usage'
import { UsagePage } from './UsagePage'

const usage: UsageView = {
  from: '2031-05-17',
  to: '2031-06-15',
  accounts: [
    { role: 'ADMIN', accounts: 1, neverSignedIn: 0 },
    { role: 'BUSINESS', accounts: 4, neverSignedIn: 1 },
    { role: 'BA', accounts: 2, neverSignedIn: 0 },
  ],
  activeUsers: [
    { day: '2031-06-15', role: 'BUSINESS', count: 2 },
    { day: '2031-06-15', role: 'BA', count: 1 },
    { day: '2031-06-01', role: 'BUSINESS', count: 3 },
  ],
  bizActive: [
    { day: '2031-06-15', bizId: 11, count: 2 },
    { day: '2031-06-13', bizId: 11, count: 1 },
    { day: '2031-06-15', bizId: null, count: 1 },
    { day: '2031-06-01', bizId: 11, count: 3 },
  ],
  created: [
    { day: '2031-06-15', role: 'BUSINESS', type: 'BIZ_REQ', written: 2, imported: 0 },
    { day: '2031-06-01', role: 'ADMIN', type: 'BIZ_REQ', written: 0, imported: 3 },
    { day: '2031-06-15', role: 'BA', type: 'GOAL', written: 1, imported: 0 },
  ],
  comments: [{ day: '2031-06-14', role: 'BUSINESS', count: 5 }],
  biz: [
    { bizId: 11, code: 'UA', name: '가업무', items: 7, undocumented: 2, lastActivity: '2031-06-14T16:01:00Z', assigned: 4 },
    { bizId: 12, code: 'UC', name: '다업무', items: 0, undocumented: 0, lastActivity: null, assigned: 2 },
    { bizId: null, code: null, name: null, items: 1, undocumented: 0, lastActivity: '2031-06-14T16:00:00Z', assigned: 0 },
  ],
  confirmResponseTime: null,
}

const cells = (row: HTMLElement) => [...row.querySelectorAll('th, td')].map((c) => c.textContent)
const rowOf = (table: HTMLElement, first: string) => {
  const row = [...table.querySelectorAll<HTMLElement>('tbody tr')].find((r) => r.querySelector('th, td')?.textContent === first)
  if (!row) throw new Error(`no row ${first}`)
  return row
}

describe('UsagePage', () => {
  beforeEach(() => {
    vi.spyOn(metaModule, 'loadMeta').mockResolvedValue({
      itemTypes: [{ code: 'GOAL', label: 'RFP 요구사항' }, { code: 'BIZ_REQ', label: '현업 요구사항' }, { code: 'SCREEN', label: '화면' }],
    } as unknown as metaModule.Meta)
    vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
      if (path === '/api/projects') return [{ id: 7, code: 'P', name: '신원장' }]
      if (path === '/api/projects/7/biz') return []
      if (path === '/api/admin/projects/7/usage') return usage
      if (path.startsWith('/api/admin/usage/page-views?')) return [{ variant: 'B', page: 'owner', views: 5, users: 2 }]
      throw new Error(`unexpected GET ${path}`)
    })
  })
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  const open = () => render(<MemoryRouter><BizProvider><UsagePage /></BizProvider></MemoryRouter>)

  it('opens on today and on the accounts nobody has used yet', async () => {
    open()
    expect((await screen.findByRole('status', { name: '요약' })).textContent).toBe('오늘 접속 3명 · 계정 7개 중 1개는 아직 한 번도 접속하지 않았습니다.')
    const accounts = screen.getByRole('table', { name: '역할별 계정' })
    expect(cells(rowOf(accounts, '현업'))).toEqual(['현업', '4', '1'])
  })

  it('shows every day of the 30 by role, newest first, zero days included', async () => {
    open()
    const active = await screen.findByRole('table', { name: '일별 접속 사용자' })
    const rows = active.querySelectorAll<HTMLElement>('tbody tr')
    expect(rows).toHaveLength(30)
    expect(cells(rows[0])).toEqual(['06-15', '0', '0', '1', '0', '2', '0', '3'])
    expect(cells(rows[1])).toEqual(['06-14', '0', '0', '0', '0', '0', '0', '0'])
    expect(cells(rowOf(active, '06-01')).at(-1)).toBe('3')
    expect(cells(rowOf(screen.getByRole('table', { name: '일별 댓글' }), '06-14'))).toEqual(['06-14', '0', '0', '0', '0', '5', '0', '5'])
  })

  it('splits created items by type and day, imports apart, and gives the 현업 요구사항 share written here', async () => {
    open()
    const byType = await screen.findByRole('table', { name: '항목 종류별 작성' })
    expect([...byType.querySelectorAll<HTMLElement>('tbody tr')].map((r) => cells(r)[0])).toEqual(['RFP 요구사항', '현업 요구사항'])
    expect(cells(rowOf(byType, '현업 요구사항'))).toEqual(['현업 요구사항', '0', '0', '0', '0', '2', '0', '3', '5'])
    expect(cells(rowOf(screen.getByRole('table', { name: '일별 작성' }), '06-01'))).toEqual(['06-01', '0', '0', '0', '0', '0', '0', '3', '3'])
    const share = screen.getByRole('region', { name: '현업 요구사항 작성 경로' })
    expect(share.querySelector('p')?.textContent).toBe('직접 작성 2건 (40%) · 가져오기 3건 (60%)')
  })

  it('lists each 업무 with its items, 필수 칸 빈 항목 and last activity, and the items with no 업무 last', async () => {
    open()
    const biz = await screen.findByRole('table', { name: '업무별 현황' })
    expect(cells(rowOf(biz, '가업무'))).toEqual(['가업무', '7', '2 (29%)', seoulText('2031-06-14T16:01:00Z')])
    expect(cells(rowOf(biz, '다업무'))).toEqual(['다업무', '0', '0', '-'])
    expect(cells([...biz.querySelectorAll<HTMLElement>('tbody tr')].at(-1)!)).toEqual(['(업무 없음)', '1', '0 (0%)', seoulText('2031-06-14T16:00:00Z')])
  })

  it('counts, per 업무, the people assigned to it who signed in each day of the last week, and those assigned to none', async () => {
    open()
    const logins = await screen.findByRole('table', { name: '업무별 접속' })
    expect(cells(logins.querySelector('thead tr')!)).toEqual(['업무', '배정', '오늘', '06-14', '06-13', '06-12', '06-11', '06-10', '06-09'])
    expect(cells(rowOf(logins, '가업무'))).toEqual(['가업무', '4', '2', '0', '1', '0', '0', '0', '0'])
    expect(cells(rowOf(logins, '다업무'))).toEqual(['다업무', '2', '0', '0', '0', '0', '0', '0', '0'])
    expect(cells(rowOf(logins, '배정 없음'))).toEqual(['배정 없음', '-', '1', '0', '0', '0', '0', '0', '0'])
  })

  it('keeps a place for 확인 응답 시간', async () => {
    open()
    const slot = await screen.findByRole('region', { name: '확인 응답 시간' })
    expect(within(slot).getByText(/확인요청에 답하기까지 걸린 시간은 아직 세지 않습니다/)).toBeTruthy()
  })
})
