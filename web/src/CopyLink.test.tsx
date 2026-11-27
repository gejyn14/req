import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { threadPath } from './comments/Thread'
import { CopyLink } from './CopyLink'
import { platform } from './platform'

describe('링크 복사', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('copies the address as it is at the click, and says so beside the button', async () => {
    const clip = vi.spyOn(platform, 'writeClipboardText').mockResolvedValue()
    let path = '/lists/SCREEN'
    render(<CopyLink what="이 목록" path={() => path} />)
    path = '/lists/SCREEN?gap=UNDOCUMENTED'
    fireEvent.click(screen.getByRole('button', { name: '링크 복사' }))
    expect(clip).toHaveBeenCalledWith(`${window.location.origin}/lists/SCREEN?gap=UNDOCUMENTED`)
    expect((await screen.findByRole('status')).textContent).toBe('복사했습니다.')
  })

  it('says when the clipboard refused, and stays ready to try again', async () => {
    vi.spyOn(platform, 'writeClipboardText').mockRejectedValue(new Error('denied'))
    render(<CopyLink what="이 항목" path={() => '/items/5'} />)
    const button = screen.getByRole('button', { name: '링크 복사' })
    fireEvent.click(button)
    expect((await screen.findByRole('status')).textContent).toBe('복사하지 못했습니다.')
    expect(button.hasAttribute('disabled')).toBe(false)
  })

  it("a thread's address opens its item on 댓글, at the thread", () => {
    expect(threadPath(5, 12)).toBe('/items/5?tab=comments#thread-12')
  })
})
