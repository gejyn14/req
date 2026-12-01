import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FilterMenu, type FilterToggle } from './FilterMenu'

const toggles = (compare: boolean, impact: boolean, toggle = vi.fn()): FilterToggle[] => [
  { label: '기준선 비교', hint: '추가, 삭제, 변경 표시', title: '기준선과 비교합니다.', on: compare, toggle: () => toggle('compare') },
  { label: '영향확인 필요', hint: '다시 볼 행만', title: '다시 볼 행만 봅니다.', on: impact, toggle: () => toggle('impact') },
]

describe('필터', () => {
  afterEach(cleanup)

  it('opens a menu of checkable items, each saying whether it is on; one turns on or off and closes it', () => {
    const toggle = vi.fn()
    render(<FilterMenu toggles={toggles(false, true, toggle)} />)
    const button = screen.getByRole('button', { name: '필터' })
    expect(button.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(button)
    const menu = screen.getByRole('menu', { name: '필터' })
    const items = within(menu).getAllByRole('menuitemcheckbox')
    expect(items.map((m) => [m.getAttribute('aria-label'), m.getAttribute('aria-checked')])).toEqual([['기준선 비교', 'false'], ['영향확인 필요', 'true']])
    expect(items[1].textContent).toBe('영향확인 필요 · 다시 볼 행만')
    expect(document.activeElement).toBe(items[0])
    fireEvent.keyDown(menu, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(items[1])
    fireEvent.click(items[0])
    expect(toggle).toHaveBeenCalledWith('compare')
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('says on the button how many are on, and which; with none on it is a plain button; with nothing to offer there is none', () => {
    const { rerender } = render(<FilterMenu toggles={toggles(true, true)} />)
    const button = screen.getByRole('button', { name: '필터' })
    expect(button.className).toContain('on')
    expect(button.querySelector('.viewcount')?.textContent).toBe('2')
    expect(button.title).toBe('기준선 비교, 영향확인 필요가 켜져 있습니다.')
    rerender(<FilterMenu toggles={toggles(false, false)} />)
    expect(button.className).not.toContain('on')
    expect(button.querySelector('.viewcount')).toBeNull()
    expect(button.title).toBe('기준선 비교, 영향확인 필요를 켜고 끕니다.')
    rerender(<FilterMenu toggles={[]} />)
    expect(screen.queryByRole('button', { name: '필터' })).toBeNull()
  })
})
