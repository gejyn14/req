import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { UserRef } from '../lookups'
import { Composer } from './Composer'
import { MentionText } from './MentionText'

const USERS: UserRef[] = [
  { id: 3, login: 'ba1', displayName: '김민준', department: '증거금운영팀', active: true },
  { id: 4, login: 'ba9', displayName: '김서윤', department: '회계운영팀', active: true },
]

function setup(props: Partial<Parameters<typeof Composer>[0]> = {}) {
  const search = vi.fn(async (q: string) => USERS.filter((u) => u.displayName.includes(q)))
  const onSubmit = vi.fn(async () => {})
  const onCancel = vi.fn()
  render(<Composer label="댓글 입력" submitLabel="등록" onSubmit={onSubmit} onCancel={onCancel} searchUsers={search} autoFocus {...props} />)
  const box = screen.getByLabelText('댓글 입력') as HTMLTextAreaElement
  const type = (text: string) => {
    fireEvent.change(box, { target: { value: text, selectionStart: text.length, selectionEnd: text.length } })
  }
  return { box, type, search, onSubmit, onCancel }
}

/** Past the picker's debounce, and its fetch. */
async function settle() {
  await act(async () => {
    vi.advanceTimersByTime(300)
    await Promise.resolve()
    await Promise.resolve()
  })
}

describe('Composer', () => {
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  it('takes the focus, and Mod+Enter sends the trimmed text, then clears it', async () => {
    const { box, type, onSubmit } = setup()
    expect(document.activeElement).toBe(box)
    type('  확인 부탁드립니다 ')
    await act(async () => {
      fireEvent.keyDown(box, { key: 'Enter', ctrlKey: true })
    })
    expect(onSubmit).toHaveBeenCalledWith('확인 부탁드립니다')
    expect(box.value).toBe('')
  })

  it('Enter alone is a line break, nothing is sent blank, and Esc cancels', async () => {
    const { box, type, onSubmit, onCancel } = setup()
    type('   ')
    await act(async () => {
      fireEvent.keyDown(box, { key: 'Enter', ctrlKey: true })
    })
    expect(onSubmit).not.toHaveBeenCalled()
    expect(fireEvent.keyDown(box, { key: 'Enter' })).toBe(true) // not prevented: the textarea breaks the line
    fireEvent.keyDown(box, { key: 'Escape' })
    expect(onCancel).toHaveBeenCalledTimes(1)
  })

  it('@ offers users from /api/users?q= after a pause; arrows move, Enter inserts the token', async () => {
    vi.useFakeTimers()
    const { box, type, search } = setup()
    type('검토 @김')
    type('검토 @김') // typing goes on: one search after the pause
    expect(search).not.toHaveBeenCalled()
    await settle()
    expect(search).toHaveBeenCalledTimes(1)
    expect(search).toHaveBeenCalledWith('김')
    const list = screen.getByRole('listbox', { name: '사용자 선택' })
    expect([...list.querySelectorAll('[role=option]')].map((o) => o.getAttribute('aria-selected'))).toEqual(['true', 'false'])
    fireEvent.keyDown(box, { key: 'ArrowDown' })
    expect(screen.getAllByRole('option')[1].getAttribute('aria-selected')).toBe('true')
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(box.value).toBe('검토 @[김서윤](user:4) ')
    expect(screen.queryByRole('listbox')).toBeNull()
  })

  it('an Enter that ends a Korean composition picks nothing; Esc closes the picker before the composer', async () => {
    vi.useFakeTimers()
    const { box, type, onCancel } = setup()
    type('@김')
    await settle()
    fireEvent.keyDown(box, { key: 'Enter', isComposing: true })
    fireEvent.keyDown(box, { key: 'Enter', keyCode: 229 })
    expect(box.value).toBe('@김')
    expect(screen.getByRole('listbox')).toBeTruthy()
    fireEvent.keyDown(box, { key: 'Escape' })
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(onCancel).not.toHaveBeenCalled()
    fireEvent.keyDown(box, { key: 'Escape' })
    expect(onCancel).toHaveBeenCalledTimes(1)
  })

  it('a failed send keeps the text and says why', async () => {
    const { box, type } = setup({ onSubmit: async () => Promise.reject(new Error('x')) })
    type('남는 글')
    await act(async () => {
      fireEvent.keyDown(box, { key: 'Enter', ctrlKey: true })
    })
    expect(box.value).toBe('남는 글')
    expect(screen.getByRole('alert').textContent).toBe('댓글을 저장하지 못했습니다.')
  })
})

describe('MentionText', () => {
  afterEach(cleanup)

  it('shows text as text, and a mention as a chip with the user\'s current name, never the name in the token', () => {
    const { container } = render(
      <p><MentionText body={'<img src=x onerror=alert(1)> @[옛 이름](user:3) 와 @[누구](user:99)'} users={new Map([[3, '김민준']])} /></p>,
    )
    expect(container.querySelector('img')).toBeNull()
    expect(container.textContent).toBe('<img src=x onerror=alert(1)> @김민준 와 @#99')
    const chips = [...container.querySelectorAll('.mention')]
    expect(chips.map((c) => c.textContent)).toEqual(['@김민준', '@#99'])
  })
})
