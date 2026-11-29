import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { UserMenu } from './UserMenu'

/** A window as wide as `width`, as matchMedia answers for the top bar's (max-width: 1199px). */
function windowOf(width: number) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(max-width: 1199px)' && width < 1200, media: query, addEventListener: () => {}, removeEventListener: () => {},
  }))
}

describe('the top bar\'s name', () => {
  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  it('on a wide screen shows 의견 보내기, 내 계정 and 로그아웃 beside the name', () => {
    windowOf(1440)
    render(<MemoryRouter><UserMenu name="김민준" role="BA" onLogout={vi.fn()} /></MemoryRouter>)
    expect(screen.getByRole('button', { name: '의견 보내기' })).toBeTruthy()
    expect(screen.getByRole('link', { name: '내 계정' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '로그아웃' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /김민준/ })).toBeNull()
  })

  it('under 1200px puts them in a menu on the name, so the bar keeps one row', () => {
    windowOf(1093)
    const onLogout = vi.fn()
    render(<MemoryRouter><UserMenu name="김민준" role="BA" onLogout={onLogout} /></MemoryRouter>)
    expect(screen.queryByRole('button', { name: '로그아웃' })).toBeNull()
    const name = screen.getByRole('button', { name: '김민준 · BA' })
    expect(name.getAttribute('aria-haspopup')).toBe('menu')
    fireEvent.click(name)
    const menu = screen.getByRole('menu', { name: '내 메뉴' })
    expect(within(menu).getAllByRole('menuitem').map((m) => m.textContent)).toEqual(['의견 보내기', '내 계정', '로그아웃'])
    expect(within(menu).getByRole('menuitem', { name: '내 계정' }).getAttribute('href')).toBe('/account')
    fireEvent.click(within(menu).getByRole('menuitem', { name: '의견 보내기' }))
    expect(screen.queryByRole('menu')).toBeNull()
    expect(screen.getByRole('dialog', { name: '의견 보내기' })).toBeTruthy()
    cleanup()

    render(<MemoryRouter><UserMenu name="김민준" role="BA" onLogout={onLogout} /></MemoryRouter>)
    fireEvent.click(screen.getByRole('button', { name: '김민준 · BA' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '로그아웃' }))
    expect(onLogout).toHaveBeenCalledTimes(1)
  })
})
