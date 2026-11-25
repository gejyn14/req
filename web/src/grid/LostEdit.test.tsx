import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { platform } from '../platform'
import { LostEdit } from './LostEdit'

describe('LostEdit', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('복사 puts the kept text on the clipboard and says so', async () => {
    const write = vi.spyOn(platform, 'writeClipboardText').mockResolvedValue()
    render(<LostEdit text="쓰던 글" onClose={() => {}} />)
    await act(async () => fireEvent.click(screen.getByRole('button', { name: '복사' })))
    expect(write).toHaveBeenCalledWith('쓰던 글')
    expect(screen.getByText('복사했습니다')).toBeTruthy()
  })

  it('where the clipboard cannot be written, 복사 says so and shows the text selected, to copy by hand', async () => {
    vi.spyOn(platform, 'writeClipboardText').mockRejectedValue(new Error('no clipboard'))
    render(<LostEdit text="쓰던 글" onClose={() => {}} />)
    await act(async () => fireEvent.click(screen.getByRole('button', { name: '복사' })))
    expect(screen.getByText(/복사하지 못했습니다/)).toBeTruthy()
    const box = screen.getByRole('textbox', { name: '복사할 글' }) as HTMLTextAreaElement
    expect(box.value).toBe('쓰던 글')
    expect(box.readOnly).toBe(true)
    expect(document.activeElement).toBe(box)
    expect([box.selectionStart, box.selectionEnd]).toEqual([0, '쓰던 글'.length])
  })

  it('a later lost edit in the open notice starts fresh: what 복사 said was about the earlier text', async () => {
    const write = vi.spyOn(platform, 'writeClipboardText').mockRejectedValue(new Error('no clipboard'))
    const { rerender } = render(<LostEdit text="먼저 쓴 글" onClose={() => {}} />)
    await act(async () => fireEvent.click(screen.getByRole('button', { name: '복사' })))
    expect(screen.getByText(/복사하지 못했습니다/)).toBeTruthy()
    rerender(<LostEdit text="나중에 쓴 글" onClose={() => {}} />)
    expect(screen.queryByText(/복사하지 못했습니다/)).toBeNull()
    expect(screen.queryByRole('textbox')).toBeNull()
    write.mockResolvedValue()
    await act(async () => fireEvent.click(screen.getByRole('button', { name: '복사' })))
    expect(screen.getByText('복사했습니다')).toBeTruthy()
    rerender(<LostEdit text="세 번째 글" onClose={() => {}} />)
    expect(screen.queryByText('복사했습니다')).toBeNull()
  })
})
