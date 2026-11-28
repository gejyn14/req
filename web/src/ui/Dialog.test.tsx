import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ConfirmDialog, FormDialog } from './Dialog'

afterEach(cleanup)

function Opener({ dialog }: { dialog: (close: () => void) => React.ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <div onKeyDown={(e) => e.key === 'x' && document.body.setAttribute('data-page-key', 'x')}>
      <button type="button" onClick={() => setOpen(true)}>열기</button>
      {open && dialog(() => setOpen(false))}
    </div>
  )
}

const opened = () => {
  const button = screen.getByRole('button', { name: '열기' })
  button.focus()
  fireEvent.click(button)
  return button
}

describe('the one dialog', () => {
  it('is a modal named by its title, with the focus on its first field', () => {
    render(<Opener dialog={(close) => (
      <FormDialog title="반려" submitLabel="반려" onSubmit={async () => null} onClose={close}>
        <input aria-label="사유" />
      </FormDialog>
    )} />)
    opened()
    const d = screen.getByRole('dialog', { name: '반려' })
    expect(d.tagName).toBe('DIALOG')
    expect(document.activeElement).toBe(within(d).getByLabelText('사유'))
  })

  it('asks before a loss with the focus on 취소, and 취소 gives the focus back to the button that opened it', async () => {
    const confirm = vi.fn(async () => null)
    render(<Opener dialog={(close) => <ConfirmDialog title="삭제할까요?" note="되돌릴 수 없습니다." submitLabel="삭제" onConfirm={confirm} onClose={close} />} />)
    const button = opened()
    const d = screen.getByRole('alertdialog', { name: '삭제할까요?' })
    expect(document.activeElement).toBe(within(d).getByRole('button', { name: '취소' }))
    fireEvent.click(within(d).getByRole('button', { name: '취소' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(confirm).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(button)
  })

  it('sends with Ctrl+Enter from a text box, and keeps the reason it could not in the dialog', async () => {
    const submit = vi.fn(async () => '권한이 없습니다.')
    render(<Opener dialog={(close) => (
      <FormDialog title="보완요청" submitLabel="보내기" onSubmit={submit} onClose={close}><textarea aria-label="내용" /></FormDialog>
    )} />)
    opened()
    const box = screen.getByLabelText('내용')
    fireEvent.keyDown(box, { key: 'Enter', ctrlKey: true })
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', '권한이 없습니다.')
    expect(submit).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('dialog', { name: '보완요청' })).toBeTruthy()
  })

  it('closes once its action is done', async () => {
    render(<Opener dialog={(close) => <FormDialog title="연결" submitLabel="연결" onSubmit={async () => null} onClose={close} />} />)
    opened()
    fireEvent.click(screen.getByRole('button', { name: '연결' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('closes on Esc, unless a list inside it took the key', async () => {
    render(<Opener dialog={(close) => (
      <FormDialog title="연결" submitLabel="연결" onSubmit={async () => null} onClose={close}>
        <input aria-label="찾기" onKeyDown={(e) => e.key === 'Escape' && (e.target as HTMLInputElement).value && e.preventDefault()} />
      </FormDialog>
    )} />)
    opened()
    const box = screen.getByLabelText('찾기') as HTMLInputElement
    box.value = '목록이 열림'
    fireEvent.keyDown(box, { key: 'Escape' })
    expect(screen.getByRole('dialog', { name: '연결' })).toBeTruthy()
    box.value = ''
    fireEvent.keyDown(box, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('keeps its keys from the screen behind it', () => {
    render(<Opener dialog={(close) => (
      <FormDialog title="이름" submitLabel="저장" onSubmit={async () => null} onClose={close}><input aria-label="이름" /></FormDialog>
    )} />)
    opened()
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'x' })
    expect(document.body.hasAttribute('data-page-key')).toBe(false)
  })
})
