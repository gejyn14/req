import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, ApiError } from '../api/http'
import { buildId } from '../buildId'
import { FeedbackButton } from './FeedbackButton'

function open(url = '/lists/BIZ_REQ?item=3') {
  render(
    <MemoryRouter initialEntries={[url]}>
      <FeedbackButton projectId={1} />
    </MemoryRouter>,
  )
  fireEvent.click(screen.getByRole('button', { name: '의견 보내기' }))
  const dialog = screen.getByRole('dialog', { name: '의견 보내기' })
  return { dialog, box: within(dialog).getByLabelText('의견') as HTMLTextAreaElement }
}

describe('FeedbackButton', () => {
  beforeEach(() => {
    // jsdom has no modal dialog. Esc and the focus return are the browser's, and e2e checks them (feedback.spec.ts).
    HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
      this.setAttribute('open', '')
    }
    HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) {
      this.removeAttribute('open')
      this.dispatchEvent(new Event('close'))
    }
  })
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('sends the text with the page and the build, then thanks the user', async () => {
    const post = vi.spyOn(api, 'post').mockResolvedValue({ id: 7 })
    const { dialog, box } = open()
    expect(document.activeElement).toBe(box)
    expect(box.maxLength).toBe(4000)
    fireEvent.change(box, { target: { value: '저장 버튼이 안 보여요' } })
    fireEvent.click(within(dialog).getByRole('button', { name: '보내기' }))

    const thanks = await within(dialog).findByRole('status')
    expect(thanks.textContent).toContain('고맙습니다')
    expect(post).toHaveBeenCalledTimes(1)
    expect(post).toHaveBeenCalledWith('/api/feedback', { projectId: 1, page: '/lists/BIZ_REQ?item=3', buildId, body: '저장 버튼이 안 보여요', purpose: null })
    expect(within(dialog).queryByLabelText('의견')).toBeNull()
    fireEvent.click(within(dialog).getByRole('button', { name: '닫기' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('asks for text before sending anything', () => {
    const post = vi.spyOn(api, 'post').mockResolvedValue({ id: 7 })
    const { dialog, box } = open()
    fireEvent.change(box, { target: { value: '   ' } })
    fireEvent.click(within(dialog).getByRole('button', { name: '보내기' }))
    expect(within(dialog).getByRole('alert').textContent).toBe('내용을 입력하세요.')
    expect(post).not.toHaveBeenCalled()
  })

  it('keeps the text and says why when sending fails', async () => {
    vi.spyOn(api, 'post').mockRejectedValue(new ApiError(0, 'NETWORK', '서버에 연결할 수 없습니다.'))
    const { dialog, box } = open()
    fireEvent.change(box, { target: { value: '느려요' } })
    fireEvent.click(within(dialog).getByRole('button', { name: '보내기' }))
    expect((await within(dialog).findByRole('alert')).textContent).toBe('서버에 연결할 수 없습니다.')
    expect((within(dialog).getByLabelText('의견') as HTMLTextAreaElement).value).toBe('느려요')
  })

  it('closes on 취소 without sending', () => {
    const post = vi.spyOn(api, 'post')
    const { dialog } = open()
    fireEvent.click(within(dialog).getByRole('button', { name: '취소' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(post).not.toHaveBeenCalled()
  })
})
