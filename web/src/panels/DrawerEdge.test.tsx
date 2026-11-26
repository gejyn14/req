import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DrawerEdge } from './DrawerEdge'

const KEY = 'req.drawer.width.7'

/** The list body at 1280 px: 204 px of page and sidebar to its left, 1060 px wide, the drawer at its right end. */
function mount(userId = 7, body = { left: 204, width: 1060 }) {
  const view = render(<div data-testid="body"><DrawerEdge userId={userId} /><aside /></div>)
  const el = screen.getByTestId('body')
  vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({
    left: body.left, right: body.left + body.width, width: body.width, top: 0, bottom: 800, height: 800, x: body.left, y: 0, toJSON: () => ({}),
  } as DOMRect)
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
