import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { homeApi } from '../home/api'
import { keyLabel, keymap, type KeyAction } from '../keymap'
import { GUIDES, guideShot } from './guides'
import { HelpLink, HelpMark } from './HelpLink'
import HelpPage from './HelpPage'
import { HELP } from './sections'
import { SHORTCUTS } from './shortcuts'

function Where() {
  const at = useLocation()
  return <p data-testid="where">{at.pathname + at.hash}</p>
}

function mount(at = '/help') {
  render(
    <MemoryRouter initialEntries={[at]}>
      <Routes>
        <Route path="/help" element={<HelpPage />} />
        <Route path="*" element={<HelpLink />} />
      </Routes>
      <Where />
    </MemoryRouter>,
  )
}

const cells = (row: HTMLElement) => within(row).getAllByRole('cell').map((c) => c.textContent)

describe('HelpPage', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('the front page has a card for every 상황별 안내 and every screen, and 차례 lists them all', () => {
    mount()
    const guides = screen.getByRole('region', { name: '상황별 안내' })
    expect(within(guides).getAllByRole('link').map((a) => a.getAttribute('href'))).toEqual(GUIDES.map((g) => `/help#${g.id}`))
    expect(within(guides).getAllByRole('link')[0].textContent).toBe(`${GUIDES[0].who}${GUIDES[0].title}${GUIDES[0].steps.length}단계`)
    const screens = screen.getByRole('region', { name: '화면별 설명' })
    expect(within(screens).getAllByRole('link').map((a) => a.getAttribute('href'))).toEqual([...HELP.map((s) => `/help#${s.id}`), '/help#keys'])
    const toc = screen.getByRole('navigation', { name: '도움말 차례' })
    expect(within(toc).getAllByRole('link').map((a) => a.getAttribute('href')))
      .toEqual(['/help', ...GUIDES.map((g) => `/help#${g.id}`), ...HELP.map((s) => `/help#${s.id}`), '/help#keys'])
    expect(within(toc).getByRole('link', { name: '처음' }).getAttribute('aria-current')).toBe('page')
  })

  it('each screen has its own page at its #id, one part per item, with the next page linked', () => {
    HELP.forEach((s, n) => {
      mount(`/help#${s.id}`)
      const page = screen.getByRole('region', { name: s.title })
      expect(page.id).toBe(s.id)
      expect(within(page).getAllByRole('listitem').length).toBe(s.items.length)
      expect(screen.queryByRole('region', { name: '상황별 안내' })).toBeNull()
      const toc = screen.getByRole('navigation', { name: '도움말 차례' })
      expect(within(toc).getByRole('link', { current: 'page' }).getAttribute('href')).toBe(`/help#${s.id}`)
      const next = within(page).getByRole('link', { name: /^다음/ })
      expect(next.getAttribute('href')).toBe(n + 1 < HELP.length ? `/help#${HELP[n + 1].id}` : '/help#keys')
      cleanup()
    })
  })

  it('a 상황별 안내 page has its steps in order, each with its picture', () => {
    const g = GUIDES[0]
    mount(`/help#${g.id}`)
    const page = screen.getByRole('region', { name: g.title })
    const steps = within(page).getAllByRole('listitem')
    expect(steps.map((li) => li.querySelector('p')?.textContent)).toEqual(g.steps.map((st) => st.text))
    expect(steps[0].querySelector('img')?.getAttribute('src')).toBe(guideShot(g.steps[0].shot!))
    expect(within(page).queryByRole('link', { name: /^이전/ })).toBeNull()
    expect(within(page).getByRole('link', { name: /^다음/ }).getAttribute('href')).toBe(`/help#${GUIDES[1].id}`)
  })

  it('찾기 lists every page holding the words, with the words around them, and a pick opens that page', async () => {
    mount()
    const find = screen.getByRole('searchbox', { name: '도움말 찾기' })
    fireEvent.change(find, { target: { value: '기준선 만들기' } })
    const found = screen.getByRole('region', { name: /^‘기준선 만들기’ 찾은 결과 \d+건$/ })
    const pick = within(found).getByRole('link', { name: /^현황을 보고 기준선을 잡을 때/ })
    expect(pick.querySelector('mark')?.textContent).toBe('기준선 만들기')
    fireEvent.click(pick)
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/help#guide-baseline'))
    expect((find as HTMLInputElement).value).toBe('')
    expect(screen.getByRole('region', { name: '현황을 보고 기준선을 잡을 때' })).toBeTruthy()

    fireEvent.change(find, { target: { value: '없는낱말' } })
    expect(screen.getByRole('region', { name: '‘없는낱말’ 찾은 결과 0건' }).textContent).toContain('맞는 도움말이 없습니다')
  })

  it('the shortcut table is keymap.ts, row for row, in the keys of this platform', () => {
    expect(Object.keys(SHORTCUTS).sort()).toEqual(Object.keys(keymap).sort())
    const expected = (mac: boolean) => (Object.entries(keymap) as [KeyAction, string | string[]][]).map(([action, binding]) => [
      SHORTCUTS[action].where, SHORTCUTS[action].what, (Array.isArray(binding) ? binding : [binding]).map((b) => keyLabel(b, mac)).join(' 또는 '),
    ])
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32')
    mount('/help#keys')
    const rows = () => within(screen.getByRole('table', { name: '단축키' })).getAllByRole('row').slice(1)
    expect(rows().map(cells)).toEqual(expected(false))
    expect(cells(rows()[0])[2]).toBe('Ctrl+Z')
    cleanup()

    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')
    mount('/help#keys')
    expect(rows().map(cells)).toEqual(expected(true))
    expect(cells(rows()[0])[2]).toBe('⌘Z')
  })

  it('안내 다시 보기 brings the first-login guide back and goes to 내 할 일', async () => {
    const show = vi.spyOn(homeApi, 'showGuide').mockResolvedValue(undefined)
    mount()
    fireEvent.click(screen.getByRole('button', { name: '안내 다시 보기' }))
    expect(show).toHaveBeenCalledOnce()
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/'))
  })

  it('opened at a screen or one of its parts, shows that screen and brings it into view', () => {
    const before = Element.prototype.scrollIntoView
    const into = vi.fn()
    Element.prototype.scrollIntoView = into
    try {
      mount('/help#list')
      expect(into.mock.contexts[0]).toBe(screen.getByRole('region', { name: '목록' }))
      cleanup()
      mount('/help#detail-flow')
      expect(screen.getByRole('region', { name: '상세' })).toBeTruthy()
      const part = into.mock.contexts[1] as HTMLElement
      expect(part.textContent).toMatch(/^진행/)
      expect(part.className).toContain('hit')
    } finally {
      Element.prototype.scrollIntoView = before
    }
  })
})

describe('HelpLink', () => {
  afterEach(cleanup)

  it('a small ? beside 진행 and 누락 점검 opens their part of the help', () => {
    render(<MemoryRouter><HelpMark at="detail-flow" what="진행" /><HelpMark at="matrix-gaps" what="누락 점검" /></MemoryRouter>)
    expect(screen.getByRole('link', { name: '진행 도움말' }).getAttribute('href')).toBe('/help#detail-flow')
    expect(screen.getByRole('link', { name: '누락 점검 도움말' }).getAttribute('href')).toBe('/help#matrix-gaps')
    cleanup()
    mount('/help#detail-flow')
    expect(document.getElementById('detail-flow')?.textContent).toMatch(/^진행/)
    cleanup()
    mount('/help#matrix-gaps')
    expect(document.getElementById('matrix-gaps')?.textContent).toMatch(/^누락 점검/)
  })

  it('? in the top bar opens the section of the page it is on', () => {
    mount('/lists/SCREEN')
    const link = screen.getByRole('link', { name: '도움말' })
    expect(link.getAttribute('href')).toBe('/help#list')
    expect(link.querySelector('svg')).not.toBeNull()
    cleanup()
    mount('/items/7/spec')
    expect(screen.getByRole('link', { name: '도움말' }).getAttribute('href')).toBe('/help#spec')
  })
})
