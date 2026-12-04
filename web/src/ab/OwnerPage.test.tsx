import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '../api/http'
import type { SessionUser } from '../api/types'
import type { OwnerPageData, SpecRow } from './api'
import { OwnerPage } from './OwnerPage'

const me = { id: 1, role: 'BA', bizIds: [3], capabilities: [], uiVariant: 'B' } as unknown as SessionUser
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ user: me }), useSignedIn: () => me }))

const spec = (id: number, alias: string | null, kind: SpecRow['kind'], partId: number | null, owner?: Partial<SpecRow>): SpecRow => ({
  id, type: 'BA_REQ', code: `REQ-B-${id}`, alias, name: `명세 ${id}`, status: '작성중', partId, ownerItemId: 10, ownerType: 'SCREEN',
  ownerCode: 'SCR-1', ownerName: '주문', origin: kind === '신규' ? 'NEW' : 'CURRENT', kind, bizId: null, ...owner,
})

const page: OwnerPageData = {
  owner: { id: 10, type: 'SCREEN', code: 'SCR-1', name: '주문', bizId: 3, ownerId: null, ownerName: null, status: '작성중' },
  parts: [{ id: 11, code: 'IO-1', name: '수량', specs: 1 }],
  specs: [spec(1, 'SCR-1-01', '현행', null), spec(2, 'SCR-1-02', '신규', 11), spec(3, 'SCR-1-03', '변경', null)],
  others: [spec(4, 'RULE-1-01', '현행', null, { ownerItemId: 20, ownerType: 'RULE', ownerCode: 'RULE-1', ownerName: '증거금' })],
  requests: [{ id: 5, code: 'REQ-H-5', name: '수량 칸', status: '제출', partId: 11 }],
  uses: [{ linkId: 30, id: 31, type: 'PROCESS', code: 'PRC-1', name: '주문 접수', status: '작성중' }],
}

describe('OwnerPage', () => {
  beforeEach(() => {
    vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
      if (path === '/api/projects/7/owners/10') return page
      if (path === '/api/items/10/screen-html') return { canUpload: false, versions: [] }
      if (path === '/api/items/10/screen-pins' || path === '/api/items/10/comments') return []
      if (path.startsWith('/api/projects/7/search')) return { items: [], comments: [], documents: [] }
      throw new Error(`unexpected GET ${path}`)
    })
  })
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  const open = () => render(<MemoryRouter><OwnerPage projectId={7} ownerId={10} /></MemoryRouter>)

  it('lists the 명세 by alias, narrows them by a component and by 구분, and writes a 요청 under the 화면', async () => {
    open()
    const mine = await screen.findByRole('region', { name: '이 화면의 명세' })
    expect(within(mine).getAllByRole('link').map((a) => a.textContent)).toEqual(['SCR-1-01REQ-B-1명세 1', 'SCR-1-02REQ-B-2명세 2', 'SCR-1-03REQ-B-3명세 3'])
    fireEvent.click(screen.getByRole('button', { name: /수량/ }))
    expect(within(mine).getAllByRole('link')).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: /화면 전체/ }))
    fireEvent.change(screen.getByRole('combobox', { name: '구분' }), { target: { value: '변경' } })
    expect(within(mine).getAllByRole('link').map((a) => a.getAttribute('href'))).toEqual(['/items/3'])
    fireEvent.change(screen.getByRole('combobox', { name: '구분' }), { target: { value: '전체' } })
    const others = screen.getByRole('region', { name: '이 화면에 영향을 주는 다른 명세' })
    expect(within(others).getByText('RULE-1 증거금')).toBeTruthy()
    expect(await screen.findByText('LLM이 만든 화면 HTML을 올리면 여기서 바로 눌러 볼 수 있습니다.')).toBeTruthy()
    expect(screen.getByRole('link', { name: '상세 정보' }).getAttribute('href')).toBe('/items/10?view=detail')
    fireEvent.click(screen.getByRole('button', { name: /수량/ }))
    expect(screen.getByRole('link', { name: '요청 쓰기' }).getAttribute('href')).toBe('/write?owner=10&part=11')
  })

  it("shows the 화면's 프로세스 and 프로그램, takes one off, and makes a new one by name, linked", async () => {
    const del = vi.spyOn(api, 'del').mockResolvedValue({ ok: true })
    const post = vi.spyOn(api, 'post').mockImplementation(async (path: string) =>
      (path === '/api/projects/7/batch' ? { createdIds: [40], rejected: [], changed: [] } : { id: 41 }))
    open()
    const uses = await screen.findByRole('region', { name: '이 화면의 프로세스와 프로그램' })
    expect(within(uses).getByRole('link').textContent).toBe('PRC-1주문 접수')
    fireEvent.click(within(uses).getByRole('button', { name: 'PRC-1 빼기' }))
    await vi.waitFor(() => expect(del).toHaveBeenCalledWith('/api/links/30'))
    fireEvent.change(within(uses).getByRole('combobox', { name: '종류' }), { target: { value: 'PROGRAM' } })
    fireEvent.change(within(uses).getByRole('combobox', { name: '연결할 프로그램' }), { target: { value: '주문 저장' } })
    const make = within(uses).getByRole('button', { name: '새로 만들기' }) as HTMLButtonElement
    await vi.waitFor(() => expect(make.disabled).toBe(false))
    fireEvent.click(make)
    await vi.waitFor(() => expect(post).toHaveBeenCalledWith('/api/links', { type: 'USES', fromId: 10, toId: 40, attrs: {} }))
    expect(post.mock.calls[0]).toEqual(['/api/projects/7/batch', { creates: [{ type: 'PROGRAM', values: { name: '주문 저장', biz: 3 } }] }])
  })
})
