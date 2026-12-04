import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from '../api/http'
import { resetMetaCache } from '../meta'
import { TEST_META } from '../panels/testing'
import { reloadSide } from '../ui/sideState'
import { ShortNav, SideNav, SideToggle } from './AppShell'

describe('SideNav', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    resetMetaCache()
  })

  it('shows every role every list, with nothing folded away', async () => {
    vi.spyOn(api, 'get').mockResolvedValue(TEST_META)
    render(<MemoryRouter><SideNav /></MemoryRouter>)
    const nav = screen.getByRole('navigation', { name: '목록' })
    await within(nav).findByRole('link', { name: '테이블' })
    expect(nav.querySelector('details')).toBeNull()
    expect(within(nav).queryByText('더 보기')).toBeNull()
    for (const name of ['현업 요구사항', 'BA 요구사항', 'IT 요건', '화면', '프로그램', '현황']) expect(within(nav).getByRole('link', { name })).toBeTruthy()
  })

  it('lists IT 요건 under 요구사항 after BA 요구사항', async () => {
    vi.spyOn(api, 'get').mockResolvedValue(TEST_META)
    render(<MemoryRouter><SideNav /></MemoryRouter>)
    const nav = screen.getByRole('navigation', { name: '목록' })
    const link = await within(nav).findByRole('link', { name: 'IT 요건' })
    expect(link.getAttribute('href')).toBe('/lists/IT_REQ')
    const reqs = within(nav).getByRole('heading', { name: '요구사항' }).closest('section')!
    expect(within(reqs).getAllByRole('link').map((l) => l.textContent).slice(0, 4)).toEqual(['RFP 요구사항', '현업 요구사항', 'BA 요구사항', 'IT 요건'])
  })

  it('leaves 하위 목록 out of the menu: they open inside their 상위 문서', async () => {
    vi.spyOn(api, 'get').mockResolvedValue(TEST_META)
    render(<MemoryRouter><SideNav /></MemoryRouter>)
    const nav = screen.getByRole('navigation', { name: '목록' })
    await within(nav).findByRole('link', { name: '화면' })
    expect(within(nav).queryByRole('heading', { name: '하위 목록' })).toBeNull()
    expect(within(nav).queryByRole('link', { name: '화면 IO 항목' })).toBeNull()
  })

  it('leaves out the lists the project hides, ERD too once 엔터티 and 테이블 are both hidden', async () => {
    vi.spyOn(api, 'get').mockResolvedValue(TEST_META)
    render(<MemoryRouter><SideNav hidden={['TABLE', 'ENTITY', 'UNIT_TEST']} /></MemoryRouter>)
    const nav = screen.getByRole('navigation', { name: '목록' })
    await within(nav).findByRole('link', { name: '프로그램' })
    const names = within(nav).getAllByRole('link').map((l) => l.textContent)
    for (const gone of ['테이블', '엔터티', '단위테스트 케이스', 'ERD']) expect(names, gone).not.toContain(gone)
    expect(names).toContain('프로그램')
  })

  it('lists 프로세스명세서 under 산출물, after 화면 and before 프로그램, to its grid list', async () => {
    vi.spyOn(api, 'get').mockResolvedValue(TEST_META)
    render(<MemoryRouter><SideNav /></MemoryRouter>)
    const group = (await screen.findByRole('heading', { name: '산출물' })).closest('section')!
    await within(group).findByRole('link', { name: '프로세스명세서' })
    expect(within(group).getAllByRole('link').map((l) => l.textContent))
      .toEqual(['엔터티', '화면', '프로세스명세서', '프로그램', '인터페이스', '테이블', '단위테스트 케이스', 'ERD'])
    expect(within(group).getByRole('link', { name: '프로세스명세서' }).getAttribute('href')).toBe('/lists/PROCESS')
  })

  it('gives a PM the 관리 of registering a team and 사용 현황, and no 의견', async () => {
    vi.spyOn(api, 'get').mockResolvedValue(TEST_META)
    render(<MemoryRouter><SideNav capabilities={['USAGE', 'TAKE_BASELINE', 'ADD_BIZ', 'REGISTER_TEAM']} /></MemoryRouter>)
    const group = (await screen.findByRole('heading', { name: '관리' })).closest('section')!
    expect(within(group).getAllByRole('link').map((l) => l.textContent)).toEqual(['프로젝트 관리', '템플릿 관리', '사용자 관리', '사용 현황'])
  })

  it('gives a BA 프로젝트 관리 for its 업무, and no 템플릿 관리 or 사용자 관리', async () => {
    vi.spyOn(api, 'get').mockResolvedValue(TEST_META)
    render(<MemoryRouter><SideNav capabilities={['ADD_BIZ']} /></MemoryRouter>)
    const group = (await screen.findByRole('heading', { name: '관리' })).closest('section')!
    expect(within(group).getAllByRole('link').map((l) => l.textContent)).toEqual(['프로젝트 관리'])
  })

  it('shows 관리 to no one without a power in it', async () => {
    vi.spyOn(api, 'get').mockResolvedValue(TEST_META)
    render(<MemoryRouter><SideNav capabilities={[]} /></MemoryRouter>)
    await screen.findByRole('link', { name: '화면' })
    expect(screen.queryByRole('heading', { name: '관리' })).toBeNull()
  })

  it('tucks away from the top bar button like Notion, shows over the page on hover, and stays tucked on the next visit', async () => {
    localStorage.removeItem('req.sideFolded')
    reloadSide()
    vi.spyOn(api, 'get').mockResolvedValue(TEST_META)
    render(<MemoryRouter><SideToggle /><SideNav /></MemoryRouter>)
    const nav = screen.getByRole('navigation', { name: '목록' })
    await within(nav).findByRole('link', { name: 'BA 요구사항' })
    const button = screen.getByRole('button', { name: '메뉴 접기' })
    expect(nav.contains(button)).toBe(false)
    expect(button.getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(button)
    expect(nav.classList.contains('folded')).toBe(true)
    expect(nav.classList.contains('peek')).toBe(false)
    fireEvent.mouseEnter(screen.getByRole('button', { name: '메뉴 펼치기' }))
    expect(nav.classList.contains('peek')).toBe(true)
    cleanup()
    reloadSide()
    render(<MemoryRouter><SideToggle /><SideNav /></MemoryRouter>)
    const again = screen.getByRole('navigation', { name: '목록' })
    expect(again.classList.contains('folded')).toBe(true)
    expect(screen.queryByRole('separator', { name: '메뉴 너비' })).toBeNull()
    // the desktop app's strip sends the same toggle
    act(() => void window.dispatchEvent(new Event('req:toggle-side')))
    expect(again.classList.contains('folded')).toBe(false)
    localStorage.removeItem('req.sideFolded')
  })

  it('is 240px wide at first; its edge steps with the arrow keys between 200 and 400, is kept, and a double click resets it', async () => {
    localStorage.removeItem('req.sideWidth')
    reloadSide()
    vi.spyOn(api, 'get').mockResolvedValue(TEST_META)
    render(<MemoryRouter><SideNav /></MemoryRouter>)
    const nav = screen.getByRole('navigation', { name: '목록' })
    const edge = screen.getByRole('separator', { name: '메뉴 너비' })
    expect(nav.style.getPropertyValue('--side-w')).toBe('240px')
    fireEvent.keyDown(edge, { key: 'ArrowRight' })
    expect(edge.getAttribute('aria-valuenow')).toBe('256')
    expect(localStorage.getItem('req.sideWidth')).toBe('256')
    for (let i = 0; i < 20; i++) fireEvent.keyDown(edge, { key: 'ArrowRight' })
    expect(nav.style.getPropertyValue('--side-w')).toBe('400px')
    for (let i = 0; i < 30; i++) fireEvent.keyDown(edge, { key: 'ArrowLeft' })
    expect(edge.getAttribute('aria-valuenow')).toBe('200')
    fireEvent.doubleClick(edge)
    expect(nav.style.getPropertyValue('--side-w')).toBe('240px')
    localStorage.removeItem('req.sideWidth')
  })

  it('opens ERD from 산출물, lit on both 논리 and 물리 ERD', async () => {
    vi.spyOn(api, 'get').mockResolvedValue(TEST_META)
    render(<MemoryRouter initialEntries={['/erd/physical']}><SideNav /></MemoryRouter>)
    const group = (await screen.findByRole('heading', { name: '산출물' })).closest('section')!
    const erd = await within(group).findByRole('link', { name: 'ERD' })
    expect(erd.getAttribute('href')).toBe('/erd/logical')
    expect(erd.classList.contains('active')).toBe(true)
  })
})

describe('ShortNav', () => {
  afterEach(cleanup)

  it('opens on the two ways in, then 목록, 보고 and 관리; 목록 holds 기획서 and every list the project keeps', () => {
    render(<MemoryRouter initialEntries={['/decks']}><ShortNav hidden={['UNIT_TEST']} capabilities={['ADD_BIZ']} /></MemoryRouter>)
    const nav = screen.getByRole('navigation', { name: '주 메뉴' })
    expect(within(nav).getAllByRole('link').map((a) => a.textContent)).toEqual(['홈', 'RFP 요구사항', '업무', '관리'])
    const lists = within(nav).getByRole('button', { name: '목록' })
    expect(lists.className).toContain('active')
    fireEvent.click(lists)
    const menu = screen.getByRole('menu', { name: '목록' })
    expect(within(menu).getByRole('menuitem', { name: '기획서' }).getAttribute('href')).toBe('/decks')
    expect(within(menu).queryByRole('menuitem', { name: '단위테스트' })).toBeNull()
    expect(within(menu).queryByRole('menuitem', { name: 'RFP 요구사항' })).toBeNull()
    fireEvent.click(within(nav).getByRole('button', { name: '보고' }))
    expect(within(screen.getByRole('menu', { name: '보고' })).getAllByRole('menuitem').map((a) => a.textContent)).toEqual(['현황', '요구사항추적표', '기준선'])
  })

  it('gives the side menu the same order beside the page', () => {
    render(<MemoryRouter><SideNav variantB capabilities={[]} /></MemoryRouter>)
    const nav = screen.getByRole('navigation', { name: '목록' })
    expect(within(nav).getAllByRole('heading').map((h) => h.textContent)).toEqual(['요구사항', '산출물', '보고'])
    expect(within(nav).getAllByRole('link').slice(0, 2).map((a) => a.textContent)).toEqual(['RFP 요구사항', '업무'])
    expect(within(within(nav).getByRole('region', { name: '요구사항' })).getByRole('link', { name: '기획서' })).toBeTruthy()
  })
})
