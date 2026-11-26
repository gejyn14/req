import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DrawerEdge } from './DrawerEdge'

const KEY = 'req.drawer.width.7'

const rect = (left: number, width: number) =>
  ({ left, right: left + width, width, top: 0, bottom: 800, height: 800, x: left, y: 0, toJSON: () => ({}) }) as DOMRect

/**
 * The list body at 1280 px: 204 px of page and sidebar to its left, 1060 px wide, the drawer at its right end, as wide as
 * `--drawer-w` says or 583 px (min(760px, 55%)) without it.
 */
function mount(userId = 7, body = { left: 204, width: 1060 }) {
  const view = render(<div data-testid="body"><DrawerEdge userId={userId} /><aside data-testid="drawer" /></div>)
  const el = screen.getByTestId('body')
  vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(rect(body.left, body.width))
  vi.spyOn(screen.getByTestId('drawer'), 'getBoundingClientRect').mockImplementation(() => {
    const w = parseFloat(widthOf(el)) || 583
    return rect(body.left + body.width - w, w)
  })
  return { body: el, edge: screen.getByRole('separator', { name: '상세 너비' }), unmount: view.unmount }
}

const widthOf = (el: HTMLElement) => el.style.getPropertyValue('--drawer-w')

function drag(edge: HTMLElement, ...xs: number[]) {
  fireEvent.mouseDown(edge, { button: 0, clientX: 700 })
  for (const x of xs) fireEvent.mouseMove(window, { clientX: x })
  fireEvent.mouseUp(window, { clientX: xs.at(-1) })
}

function windowWidth(w: number) {
  Object.defineProperty(window, 'innerWidth', { value: w, configurable: true })
}

describe('DrawerEdge', () => {
  beforeEach(() => {
    localStorage.clear()
    windowWidth(1280)
  })
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('leaves the drawer at its default width until someone sizes it', () => {
    const { body } = mount()
    expect(widthOf(body)).toBe('')
  })

  it('dragging the left edge sizes the drawer, from 420 px up to what leaves the grid its first two columns', () => {
    const { body, edge } = mount()
    fireEvent.mouseDown(edge, { button: 0, clientX: 700 })
    fireEvent.mouseMove(window, { clientX: 664 })
    expect(widthOf(body)).toBe('600px')
    fireEvent.mouseMove(window, { clientX: 1100 })
    expect(widthOf(body)).toBe('420px')
    // 1060 - 12 (gap) - 420 (#, 요구사항ID and 요구사항명) = 628, under 75% of the window (960).
    fireEvent.mouseMove(window, { clientX: 100 })
    expect(widthOf(body)).toBe('628px')
    fireEvent.mouseUp(window, { clientX: 100 })
    fireEvent.mouseMove(window, { clientX: 664 })
    expect(widthOf(body)).toBe('628px')
  })

  it('leaves the grid room for its row number as wide as the list draws it', () => {
    const { body, edge } = mount()
    body.style.setProperty('--rownum-w', '102px')
    drag(edge, 0)
    // 1060 - 12 (gap) - 364 (요구사항ID and 요구사항명) - 102
    expect(widthOf(body)).toBe('582px')
    act(() => edge.focus())
    expect(edge.getAttribute('aria-valuemax')).toBe('582')
  })

  it('on a very wide window it stops at 75% of the window', () => {
    windowWidth(3000)
    const { body, edge } = mount(7, { left: 204, width: 2780 })
    drag(edge, 0)
    expect(widthOf(body)).toBe('2250px')
  })

  it('keeps the width for the next time, per user', () => {
    const first = mount()
    drag(first.edge, 664)
    expect(localStorage.getItem(KEY)).toBe('600')
    first.unmount()

    expect(widthOf(mount().body)).toBe('600px')
    cleanup()
    expect(widthOf(mount(8).body)).toBe('')
  })

  it('a double-click goes back to the default width, now and next time', () => {
    localStorage.setItem(KEY, '600')
    const { body, edge, unmount } = mount()
    expect(widthOf(body)).toBe('600px')
    fireEvent.doubleClick(edge)
    expect(widthOf(body)).toBe('')
    unmount()
    expect(widthOf(mount().body)).toBe('')
  })

  it('the edge takes the keyboard: ← and → change the width by 16, with Shift by 64, Home goes back to the default', () => {
    const { body, edge } = mount()
    expect(edge.tabIndex).toBe(0)
    expect(edge.getAttribute('aria-orientation')).toBe('vertical')
    act(() => edge.focus())
    expect(document.activeElement).toBe(edge)
    const aria = () => [edge.getAttribute('aria-valuenow'), edge.getAttribute('aria-valuemin'), edge.getAttribute('aria-valuemax')]
    // 1060 - 12 (gap) - 420 (#, 요구사항ID and 요구사항명) = 628 at most
    expect(aria()).toEqual(['583', '420', '628'])

    fireEvent.keyDown(edge, { key: 'ArrowLeft' })
    expect(widthOf(body)).toBe('599px')
    expect(aria()[0]).toBe('599')
    fireEvent.keyDown(edge, { key: 'ArrowRight' })
    fireEvent.keyDown(edge, { key: 'ArrowRight' })
    expect(widthOf(body)).toBe('567px')
    fireEvent.keyDown(edge, { key: 'ArrowLeft', shiftKey: true })
    expect(widthOf(body)).toBe('628px')
    expect(localStorage.getItem(KEY)).toBe('628')
    fireEvent.keyDown(edge, { key: 'ArrowRight', shiftKey: true })
    expect(widthOf(body)).toBe('564px')
    for (let i = 0; i < 5; i++) fireEvent.keyDown(edge, { key: 'ArrowRight', shiftKey: true })
    expect(widthOf(body)).toBe('420px')
    expect(aria()[0]).toBe('420')

    fireEvent.keyDown(edge, { key: 'Home' })
    expect(widthOf(body)).toBe('')
    expect(localStorage.getItem(KEY)).toBeNull()
    expect(aria()[0]).toBe('583')
  })

  it('a stored width that is not one is ignored', () => {
    localStorage.setItem(KEY, 'wide')
    expect(widthOf(mount().body)).toBe('')
  })

  it('still sizes the drawer when the browser refuses storage', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied')
    })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied')
    })
    const { body, edge } = mount()
    expect(widthOf(body)).toBe('')
    drag(edge, 664)
    expect(widthOf(body)).toBe('600px')
  })
})
