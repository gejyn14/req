import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FileMenu } from './FileMenu'

describe('파일', () => {
  afterEach(cleanup)

  it('opens a menu of what may be done with files, by group; a command runs and closes it', () => {
    const run = vi.fn()
    render(
      <MemoryRouter>
        <FileMenu groups={[
          { label: '내보내기', actions: [{ label: '엑셀 내보내기', hint: '보이는 행과 열', title: '엑셀 파일로 내려받습니다.', run }, { label: '문서로 보기', title: '인쇄합니다.', to: '/doc' }] },
          { label: '가져오기', actions: [] },
        ]} />
      </MemoryRouter>,
    )
    const button = screen.getByRole('button', { name: '파일' })
    expect(button.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(button)
    const menu = screen.getByRole('menu', { name: '파일' })
    expect(within(menu).getAllByRole('menuitem').map((m) => m.getAttribute('aria-label'))).toEqual(['엑셀 내보내기', '문서로 보기'])
    expect(within(menu).queryByText('가져오기')).toBeNull()
    expect(within(menu).getByRole('menuitem', { name: '문서로 보기' }).getAttribute('href')).toBe('/doc')
    expect(within(menu).getByRole('menuitem', { name: '엑셀 내보내기' }).textContent).toBe('엑셀 내보내기 · 보이는 행과 열')
    fireEvent.click(within(menu).getByRole('menuitem', { name: '엑셀 내보내기' }))
    expect(run).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('a command that cannot run now does nothing; with nothing to offer there is no button', () => {
    const run = vi.fn()
    render(<MemoryRouter><FileMenu groups={[{ label: '내보내기', actions: [{ label: '엑셀 내보내기', title: '', run, disabled: true }] }]} /></MemoryRouter>)
    fireEvent.click(screen.getByRole('button', { name: '파일' }))
    const item = screen.getByRole('menuitem', { name: '엑셀 내보내기' })
    expect(item.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(item)
    expect(run).not.toHaveBeenCalled()
    cleanup()
    render(<MemoryRouter><FileMenu groups={[{ label: '내보내기', actions: [] }]} /></MemoryRouter>)
    expect(screen.queryByRole('button', { name: '파일' })).toBeNull()
  })
})
