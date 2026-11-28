import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { homeApi } from '../home/api'
import { keyLabel, keymap, type KeyAction } from '../keymap'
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

  it('has a section per screen, each with its anchor, then the shortcuts', () => {
    mount()
    for (const s of HELP) {
      const region = screen.getByRole('region', { name: s.title })
      expect(region.id).toBe(s.id)
      expect(within(region).getAllByRole('listitem').length).toBe(s.items.length)
    }
    expect(screen.getByRole('region', { name: '단축키' }).id).toBe('keys')
    const toc = screen.getByRole('navigation', { name: '차례' })
    expect(within(toc).getAllByRole('link').map((a) => a.getAttribute('href'))).toEqual([...HELP.map((s) => `/help#${s.id}`), '/help#keys'])
  })

  it('the shortcut table is keymap.ts, row for row, in the keys of this platform', () => {
    expect(Object.keys(SHORTCUTS).sort()).toEqual(Object.keys(keymap).sort())
    const expected = (mac: boolean) => (Object.entries(keymap) as [KeyAction, string | string[]][]).map(([action, binding]) => [
      SHORTCUTS[action].where, SHORTCUTS[action].what, (Array.isArray(binding) ? binding : [binding]).map((b) => keyLabel(b, mac)).join(' 또는 '),
    ])
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32')
    mount()
    const rows = () => within(screen.getByRole('table', { name: '단축키' })).getAllByRole('row').slice(1)
    expect(rows().map(cells)).toEqual(expected(false))
    expect(cells(rows()[0])[2]).toBe('Ctrl+Z')
    cleanup()

    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')
    mount()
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

  it('opened at a section or one of its parts, brings it into view', () => {
    const before = Element.prototype.scrollIntoView
    const into = vi.fn()
    Element.prototype.scrollIntoView = into
    try {
      mount('/help#list')
      expect(into.mock.contexts[0]).toBe(screen.getByRole('region', { name: '목록' }))
      cleanup()
      mount('/help#detail-flow')
      expect((into.mock.contexts[1] as HTMLElement).textContent).toMatch(/^진행/)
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
    mount()
    expect(document.getElementById('detail-flow')?.textContent).toMatch(/^진행/)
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
