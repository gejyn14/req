import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api, ApiError } from '../api/http'
import { attachmentApi } from '../attachments/api'
import type { AttachmentView } from '../attachments/types'
import { resetLookups, type UserRef } from '../lookups'
import { resetMetaCache } from '../meta'
import { platform } from '../platform'
import type { ItemHit } from '../search/api'
import { Composer } from './Composer'
import { MentionText } from './MentionText'

const USERS: UserRef[] = [
  { id: 3, login: 'ba1', displayName: '김민준', department: '증거금운영팀', active: true },
  { id: 4, login: 'ba9', displayName: '김서윤', department: '회계운영팀', active: true },
]

const ITEMS: ItemHit[] = [
  { item: { id: 21, type: 'SCREEN', code: 'SCR-21', name: '로그인 화면', origin: 'NEW', status: '작성중', bizId: 3 }, parentCode: null, snippet: '' },
]

function setup(props: Partial<Parameters<typeof Composer>[0]> = {}) {
  const search = vi.fn(async (q: string) => USERS.filter((u) => u.displayName.includes(q)))
  const items = vi.fn(async (q: string) => ITEMS.filter((h) => h.item.name!.includes(q)))
  const onSubmit = vi.fn(async () => {})
  const onCancel = vi.fn()
  render(<Composer label="댓글 입력" submitLabel="등록" onSubmit={onSubmit} onCancel={onCancel} searchUsers={search} searchItems={items}
    autoFocus {...props} />)
  const box = screen.getByLabelText('댓글 입력') as HTMLTextAreaElement
  const type = (text: string) => {
    fireEvent.change(box, { target: { value: text, selectionStart: text.length, selectionEnd: text.length } })
  }
  return { box, type, search, items, onSubmit, onCancel }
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

  it('says the keys that send as this computer names them: ⌘Enter on a Mac, Ctrl+Enter on Windows (W1 개발자 v2 finding 10)', () => {
    const mac = vi.spyOn(platform, 'isMac').mockReturnValue(true)
    setup()
    expect(screen.getByText(/Enter로 등록합니다\.$/).textContent).toContain('⌘Enter로 등록합니다.')
    cleanup()
    mac.mockReturnValue(false)
    setup()
    expect(screen.getByText(/Enter로 등록합니다\.$/).textContent).toContain('Ctrl+Enter로 등록합니다.')
    mac.mockRestore()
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

  it('@ offers users from /api/users?q= after a pause; arrows move, Enter puts the name in the box and the token in what is sent', async () => {
    vi.useFakeTimers()
    const { box, type, search, onSubmit } = setup({ itemId: 7 })
    type('검토 @김')
    type('검토 @김') // typing goes on: one search after the pause
    expect(search).not.toHaveBeenCalled()
    await settle()
    expect(search).toHaveBeenCalledTimes(1)
    expect(search).toHaveBeenCalledWith('김', 7)
    const list = screen.getByRole('listbox', { name: '사용자 선택' })
    expect([...list.querySelectorAll('[role=option]')].map((o) => o.getAttribute('aria-selected'))).toEqual(['true', 'false'])
    fireEvent.keyDown(box, { key: 'ArrowDown' })
    expect(screen.getAllByRole('option')[1].getAttribute('aria-selected')).toBe('true')
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(box.value).toBe('검토 @김서윤 ')
    expect(screen.queryByRole('listbox')).toBeNull()
    type('검토 @김서윤 님 봐 주세요')
    await act(async () => {
      fireEvent.keyDown(box, { key: 'Enter', ctrlKey: true })
    })
    expect(onSubmit).toHaveBeenCalledWith('검토 @[김서윤](user:4) 님 봐 주세요')
  })

  it('a comment edited shows its mentions as names, and sends them back as they were', async () => {
    const { box, onSubmit } = setup({ initial: '@[김민준](user:3) 봐 주세요 #[SCR-21 로그인 화면](item:21)' })
    expect(box.value).toBe('@김민준 봐 주세요 #SCR-21 로그인 화면')
    await act(async () => {
      fireEvent.keyDown(box, { key: 'Enter', ctrlKey: true })
    })
    expect(onSubmit).toHaveBeenCalledWith('@[김민준](user:3) 봐 주세요 #[SCR-21 로그인 화면](item:21)')
  })

  it('# offers items by code or name the same way, and Enter inserts the item token', async () => {
    vi.useFakeTimers()
    const { box, type, items, search } = setup()
    type('화면 #로그')
    await settle()
    expect(items).toHaveBeenCalledWith('로그')
    expect(search).not.toHaveBeenCalled()
    const option = within(screen.getByRole('listbox', { name: '항목 선택' })).getByRole('option')
    expect(option.textContent).toContain('SCR-21')
    expect(option.textContent).toContain('작성중')
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(box.value).toBe('화면 #SCR-21 로그인 화면 ')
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
    expect(screen.getByRole('alert').textContent).toBe('댓글을 저장하지 못했습니다. 잠시 뒤 다시 해 보세요.')
  })
})

describe('Composer with attachments', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    resetMetaCache()
  })

  const png = (name: string) => new File([new Uint8Array(4)], name, { type: 'image/png' })
  const saved = (id: number, fileName: string) => ({ id, itemId: null, commentId: 40, fileName } as AttachmentView)
  const clip = (files: File[], text = '') => ({
    clipboardData: { getData: (t: string) => (t === 'text/plain' ? text : ''), files, items: files.map((f) => ({ kind: 'file', type: f.type, getAsFile: () => f })) },
  })

  function attachSetup() {
    vi.spyOn(api, 'get').mockRejectedValue(new Error('no meta here'))
    const onSubmit = vi.fn(async () => 40)
    const onSaved = vi.fn()
    render(<Composer label="새 댓글" submitLabel="등록" onSubmit={onSubmit} onSaved={onSaved} attachments searchUsers={async () => []} />)
    const box = screen.getByLabelText('새 댓글') as HTMLTextAreaElement
    const chips = () => screen.queryByRole('list', { name: '첨부할 파일' })
    const names = () => [...(chips()?.querySelectorAll('.upname') ?? [])].map((n) => n.textContent)
    return { box, onSubmit, onSaved, chips, names }
  }

  it('stages pasted, dropped and picked files as chips that can be taken off; text on the clipboard pastes as text', async () => {
    const { box, chips, names } = attachSetup()
    fireEvent.paste(box, clip([png('붙임.png')]))
    const dropped = png('끌어옴.png')
    fireEvent.drop(box, { dataTransfer: { files: [dropped], items: [{ kind: 'file', type: 'image/png', getAsFile: () => dropped }], types: ['Files'] } })
    fireEvent.change(screen.getByLabelText('파일 첨부', { selector: 'input' }), { target: { files: [new File(['x'], '고른.txt')] } })
    expect(names()).toEqual(['붙임.png', '끌어옴.png', '고른.txt'])
    const notDefault = fireEvent.paste(box, clip([png('글과함께.png')], '글'))
    expect(notDefault).toBe(true) // the browser pastes the text
    expect(within(chips()!).getAllByRole('listitem')).toHaveLength(3)
    fireEvent.click(within(chips()!).getAllByRole('button', { name: '빼기' })[1])
    expect(names()).toEqual(['붙임.png', '고른.txt'])
  })

  it('on 등록 the comment is saved first, then each file goes to it; all saved: onSaved', async () => {
    const { box, onSubmit, onSaved, chips } = attachSetup()
    const upload = vi.spyOn(attachmentApi, 'toComment').mockImplementation(async (_id, f) => saved(1, f.name))
    fireEvent.paste(box, clip([png('하나.png'), png('둘.png')]))
    fireEvent.change(box, { target: { value: '화면 보세요' } })
    await act(async () => fireEvent.click(screen.getByRole('button', { name: '등록' })))
    expect(onSubmit).toHaveBeenCalledWith('화면 보세요')
    expect(upload.mock.calls.map(([id, f]) => [id, f.name])).toEqual([[40, '하나.png'], [40, '둘.png']])
    expect(onSaved).toHaveBeenCalledTimes(1)
    expect(chips()).toBeNull()
  })

  it('a file that fails stays with 다시 시도 while the comment stays saved (not sent twice)', async () => {
    const { box, onSubmit, onSaved, chips } = attachSetup()
    const upload = vi.spyOn(attachmentApi, 'toComment')
      .mockResolvedValueOnce(saved(1, '하나.png'))
      .mockRejectedValueOnce(new ApiError(500, 'UPLOAD_FAILED', '파일을 저장하지 못했습니다. 다시 올려 주세요.'))
      .mockResolvedValueOnce(saved(2, '둘.png'))
    fireEvent.paste(box, clip([png('하나.png'), png('둘.png')]))
    fireEvent.change(box, { target: { value: '본문' } })
    await act(async () => fireEvent.click(screen.getByRole('button', { name: '등록' })))
    expect(onSaved).not.toHaveBeenCalled()
    const left = within(chips()!).getAllByRole('listitem')
    expect(left).toHaveLength(1)
    expect(left[0].textContent).toContain('둘.png')
    expect(left[0].textContent).toContain('파일을 저장하지 못했습니다.')
    expect(screen.getByText(/댓글은 등록되었습니다/)).toBeTruthy()
    await act(async () => fireEvent.click(within(left[0]).getByRole('button', { name: '다시 시도' })))
    expect(upload).toHaveBeenCalledTimes(3)
    expect(upload.mock.calls[2][0]).toBe(40)
    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(onSaved).toHaveBeenCalledTimes(1)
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

  it('an item token is the item\'s chip with its live code, name and status, or 삭제된 항목', async () => {
    vi.spyOn(api, 'get').mockResolvedValue([{ id: 5, type: 'SCREEN', code: 'SCR-5', name: '새 이름', origin: 'NEW', status: '검토중', bizId: null }])
    const { container } = render(<p><MentionText body={'#[SCR-5 옛 이름](item:5) 와 #[SCR-6 지운 것](item:6)'} users={new Map()} projectId={1} /></p>)
    await waitFor(() => expect(container.textContent).toBe('SCR-5 새 이름 검토중 와 삭제된 항목'))
    expect(api.get).toHaveBeenCalledWith('/api/projects/1/items/refs?ids=5,6')
    vi.restoreAllMocks()
    resetLookups()
  })
})
