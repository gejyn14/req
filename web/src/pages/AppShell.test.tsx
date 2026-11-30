import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from '../api/http'
import { resetMetaCache } from '../meta'
import { TEST_META } from '../panels/testing'
import { reloadSide } from '../ui/sideState'
import { SideNav, SideToggle } from './AppShell'

describe('SideNav', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    resetMetaCache()
  })

  it('a 현업 sees 내 할 일, 현업 요구사항 and BA 요구사항, and the other lists folded under 더 보기', async () => {
    vi.spyOn(api, 'get').mockResolvedValue(TEST_META)
    render(<MemoryRouter><SideNav role="BUSINESS" /></MemoryRouter>)
    const nav = screen.getByRole('navigation', { name: '목록' })
    await within(nav).findByRole('link', { name: 'BA 요구사항' })
    const more = within(nav).getByText('더 보기').closest('details')!
    expect(more.open).toBe(false)
    const shown = within(nav).getAllByRole('link').filter((l) => !more.contains(l))
    expect(shown.map((l) => [l.textContent, l.getAttribute('href')])).toEqual([['내 할 일', '/'], ['현업 요구사항', '/lists/BIZ_REQ'], ['BA 요구사항', '/lists/BA_REQ']])
    expect(within(more).getByRole('link', { name: '화면' }).getAttribute('href')).toBe('/lists/SCREEN')
    expect(within(more).getByRole('link', { name: '현황' })).toBeTruthy()
    expect(within(more).queryByRole('link', { name: '현업 요구사항' })).toBeNull()
  })

  it('lists IT 요건 under 요구사항 after BA 요구사항 for a BA, and under 더 보기 for a 개발자 and a 현업', async () => {
    vi.spyOn(api, 'get').mockResolvedValue(TEST_META)
    render(<MemoryRouter><SideNav role="BA" /></MemoryRouter>)
    const nav = screen.getByRole('navigation', { name: '목록' })
    const link = await within(nav).findByRole('link', { name: 'IT 요건' })
    expect(link.getAttribute('href')).toBe('/lists/IT_REQ')
    const reqs = within(nav).getByRole('heading', { name: '요구사항' }).closest('section')!
    expect(within(reqs).getAllByRole('link').map((l) => l.textContent).slice(0, 4)).toEqual(['추진 과제', '현업 요구사항', 'BA 요구사항', 'IT 요건'])
    for (const role of ['DEV', 'BUSINESS'] as const) {
      cleanup()
      render(<MemoryRouter><SideNav role={role} /></MemoryRouter>)
      const folded = await within(screen.getByRole('navigation', { name: '목록' })).findByRole('link', { name: 'IT 요건' })
      expect(folded.closest('details'), role).not.toBeNull()
    }
  })

  it('gives a 개발자 내 할 일, BA 요구사항 and the 화면, 프로그램 and 테이블 they build, the rest under 더 보기', async () => {
    vi.spyOn(api, 'get').mockResolvedValue(TEST_META)
    render(<MemoryRouter><SideNav role="DEV" /></MemoryRouter>)
    const nav = screen.getByRole('navigation', { name: '목록' })
    await within(nav).findByRole('link', { name: '테이블' })
    const more = within(nav).getByText('더 보기').closest('details')!
    expect(within(nav).getAllByRole('link').filter((l) => !more.contains(l)).map((l) => l.textContent))
      .toEqual(['내 할 일', 'BA 요구사항', '화면', '프로그램', '테이블'])
  })

  it('leaves 하위 목록 out of the menu: they open inside their 상위 문서', async () => {
    vi.spyOn(api, 'get').mockResolvedValue(TEST_META)
    render(<MemoryRouter><SideNav role="BA" /></MemoryRouter>)
    const nav = screen.getByRole('navigation', { name: '목록' })
    await within(nav).findByRole('link', { name: '화면' })
    expect(within(nav).queryByRole('heading', { name: '하위 목록' })).toBeNull()
    expect(within(nav).queryByRole('link', { name: '화면 IO 항목' })).toBeNull()
  })

  it('leaves out the lists the project hides, ERD too once 엔터티 and 테이블 are both hidden', async () => {
    vi.spyOn(api, 'get').mockResolvedValue(TEST_META)
    render(<MemoryRouter><SideNav role="DEV" hidden={['TABLE', 'ENTITY', 'UNIT_TEST']} /></MemoryRouter>)
    const nav = screen.getByRole('navigation', { name: '목록' })
    await within(nav).findByRole('link', { name: '프로그램' })
    const names = within(nav).getAllByRole('link').map((l) => l.textContent)
    for (const gone of ['테이블', '엔터티', '단위테스트 케이스', 'ERD']) expect(names, gone).not.toContain(gone)
    expect(names.slice(0, 4)).toEqual(['내 할 일', 'BA 요구사항', '화면', '프로그램'])
  })

  it('opens 더 보기 for a 현업 who is on one of its lists', async () => {
    vi.spyOn(api, 'get').mockResolvedValue(TEST_META)
    render(<MemoryRouter initialEntries={['/lists/SCREEN']}><SideNav role="BUSINESS" /></MemoryRouter>)
    const link = await screen.findByRole('link', { name: '화면' })
    expect(link.closest('details')!.open).toBe(true)
  })

  it('lists 프로세스명세서 under 산출물, after 화면 and before 프로그램, to its grid list', async () => {
    vi.spyOn(api, 'get').mockResolvedValue(TEST_META)
    render(<MemoryRouter><SideNav role="BA" /></MemoryRouter>)
    const group = (await screen.findByRole('heading', { name: '산출물' })).closest('section')!
    await within(group).findByRole('link', { name: '프로세스명세서' })
    expect(within(group).getAllByRole('link').map((l) => l.textContent))
      .toEqual(['엔터티', '화면', '프로세스명세서', '프로그램', '인터페이스', '테이블', '단위테스트 케이스', 'ERD'])
    expect(within(group).getByRole('link', { name: '프로세스명세서' }).getAttribute('href')).toBe('/lists/PROCESS')
  })

  it('gives a PM the 관리 of registering a team and 사용 현황, and no 의견', async () => {
    vi.spyOn(api, 'get').mockResolvedValue(TEST_META)
    render(<MemoryRouter><SideNav role="PM" capabilities={['USAGE', 'TAKE_BASELINE', 'ADD_BIZ', 'REGISTER_TEAM']} /></MemoryRouter>)
    const group = (await screen.findByRole('heading', { name: '관리' })).closest('section')!
    expect(within(group).getAllByRole('link').map((l) => l.textContent)).toEqual(['프로젝트 관리', '템플릿 관리', '사용자 관리', '사용 현황'])
  })

  it('gives a BA 프로젝트 관리 for its 업무, and no 템플릿 관리 or 사용자 관리', async () => {
    vi.spyOn(api, 'get').mockResolvedValue(TEST_META)
    render(<MemoryRouter><SideNav role="BA" capabilities={['ADD_BIZ']} /></MemoryRouter>)
    const group = (await screen.findByRole('heading', { name: '관리' })).closest('section')!
    expect(within(group).getAllByRole('link').map((l) => l.textContent)).toEqual(['프로젝트 관리'])
  })

  it('shows 관리 to no one without a power in it', async () => {
    vi.spyOn(api, 'get').mockResolvedValue(TEST_META)
    render(<MemoryRouter><SideNav role="VIEWER" capabilities={[]} /></MemoryRouter>)
    await screen.findByRole('link', { name: '화면' })
    expect(screen.queryByRole('heading', { name: '관리' })).toBeNull()
  })

  it('tucks away from the top bar button like Notion, shows over the page on hover, and stays tucked on the next visit', async () => {
    localStorage.removeItem('req.sideFolded')
    reloadSide()
    vi.spyOn(api, 'get').mockResolvedValue(TEST_META)
    render(<MemoryRouter><SideToggle /><SideNav role="BA" /></MemoryRouter>)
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
    render(<MemoryRouter><SideToggle /><SideNav role="BA" /></MemoryRouter>)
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
    render(<MemoryRouter><SideNav role="BA" /></MemoryRouter>)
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
    render(<MemoryRouter initialEntries={['/erd/physical']}><SideNav role="BA" /></MemoryRouter>)
    const group = (await screen.findByRole('heading', { name: '산출물' })).closest('section')!
    const erd = await within(group).findByRole('link', { name: 'ERD' })
    expect(erd.getAttribute('href')).toBe('/erd/logical')
    expect(erd.classList.contains('active')).toBe(true)
  })
})
