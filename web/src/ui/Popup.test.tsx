import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { Popup } from './Popup'
import { tab, Tablist } from './Tablist'

afterEach(cleanup)

function MenuOpener() {
  const [button, setButton] = useState<HTMLButtonElement | null>(null)
  const [open, setOpen] = useState(false)
  const [how, setHow] = useState('')
  return (
    <>
      <button ref={setButton} type="button" onClick={() => setOpen((o) => !o)}>열 메뉴</button>
      <button type="button">다른 곳</button>
      <output>{how}</output>
      {open && button && (
        <Popup label="이름 열" role="menu" anchor={button} width={200} trigger={button} onClose={(h) => {
          setHow(h)
          setOpen(false)
        }}>
          <button type="button" role="menuitem">오름차순 정렬</button>
          <button type="button" role="menuitem" aria-disabled>정렬 해제</button>
          <button type="button" role="menuitem">숨기기</button>
        </Popup>
      )}
    </>
  )
}

const open = () => {
  const b = screen.getByRole('button', { name: '열 메뉴' })
  b.focus()
  fireEvent.click(b)
  return b
}

describe('the one menu and popover', () => {
  it('puts the focus on its first item, and the arrows, Home and End move through the items', () => {
    render(<MenuOpener />)
    open()
    const menu = screen.getByRole('menu', { name: '이름 열' })
    const [first, second, third] = screen.getAllByRole('menuitem')
    expect(document.activeElement).toBe(first)
    fireEvent.keyDown(menu, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(second)
    fireEvent.keyDown(menu, { key: 'End' })
    expect(document.activeElement).toBe(third)
    fireEvent.keyDown(menu, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(first)
    fireEvent.keyDown(menu, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(third)
    fireEvent.keyDown(menu, { key: 'Home' })
    expect(document.activeElement).toBe(first)
  })

  it('closes on Esc and gives the focus back to the button that opened it', async () => {
    render(<MenuOpener />)
    const b = open()
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    expect(screen.getByRole('status').textContent).toBe('escape')
    await waitFor(() => expect(document.activeElement).toBe(b))
  })

  it('closes on a press outside it, but not on its own button (whose click closes it)', () => {
    render(<MenuOpener />)
    open()
    fireEvent.pointerDown(screen.getByRole('button', { name: '열 메뉴' }))
    expect(screen.queryByRole('menu')).not.toBeNull()
    fireEvent.pointerDown(screen.getByRole('button', { name: '다른 곳' }))
    expect(screen.queryByRole('menu')).toBeNull()
    expect(screen.getByRole('status').textContent).toBe('outside')
  })
})

function Tabs() {
  const [on, setOn] = useState('a')
  return (
    <Tablist label="보기">
      {['a', 'b', 'c'].map((t) => <button key={t} type="button" {...tab(t === on)} onClick={() => setOn(t)}>{t}</button>)}
    </Tablist>
  )
}

describe('the one tab set', () => {
  it('is one Tab stop, and the arrows move between tabs without opening them', () => {
    render(<Tabs />)
    const [a, b, c] = screen.getAllByRole('tab')
    expect([a, b, c].map((t) => t.tabIndex)).toEqual([0, -1, -1])
    a.focus()
    fireEvent.keyDown(a, { key: 'ArrowRight' })
    expect(document.activeElement).toBe(b)
    expect(a.getAttribute('aria-selected')).toBe('true')
    fireEvent.keyDown(b, { key: 'ArrowLeft' })
    fireEvent.keyDown(a, { key: 'ArrowLeft' })
    expect(document.activeElement).toBe(c)
    fireEvent.click(c)
    expect([a, b, c].map((t) => t.tabIndex)).toEqual([-1, -1, 0])
  })
})
