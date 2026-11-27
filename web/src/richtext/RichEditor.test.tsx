import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { Editor } from '@tiptap/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { RichEditor } from './RichEditor'
import type { RichNode } from './value'

beforeAll(() => {
  // ProseMirror measures the selection to scroll it into view; jsdom has no layout.
  const rect = { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON: () => ({}) }
  Range.prototype.getClientRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] }) as unknown as DOMRectList
  Range.prototype.getBoundingClientRect = () => rect as DOMRect
  document.elementFromPoint = () => null
})

const BODY: RichNode = {
  type: 'doc', content: [
    { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: '증거금 한도' }] },
    { type: 'bulletList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: '1회 1억 원' }] }] }] },
    { type: 'image', attrs: { src: 'attachment:9', alt: '화면', title: null, width: null, height: null } },
  ],
}

/** A paste of one screenshot, as the browser hands it to the editor: a file and no text. */
function pasteImage(target: Element, file: File) {
  const event = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', {
    value: { getData: () => '', items: [{ kind: 'file', type: file.type, getAsFile: () => file }], files: [file], types: ['Files'] },
  })
  target.dispatchEvent(event)
}

/** A paste of text only, as the browser hands it to the editor. */
function pasteText(target: Element, text: string) {
  const event = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', {
    value: { getData: (t: string) => (t === 'text/plain' ? text : ''), items: [], files: [], types: ['text/plain'] },
  })
  target.dispatchEvent(event)
}

describe('RichEditor', () => {
  afterEach(cleanup)

  it('renders a document: headings, lists and the item\'s pictures, with the toolbar to change it', async () => {
    render(<RichEditor doc={BODY} label="요구 내용" editable />)
    expect(await screen.findByRole('heading', { level: 2, name: '증거금 한도' })).toBeTruthy()
    expect(screen.getByRole('listitem').textContent).toBe('1회 1억 원')
    expect(screen.getByRole('img', { name: '화면' }).getAttribute('src')).toBe('/api/attachments/9')
    const tools = screen.getByRole('toolbar', { name: '서식' })
    for (const name of ['제목 1', '제목 2', '제목 3', '굵게', '기울임', '글머리 목록', '번호 목록', '표 넣기', '링크']) {
      expect(tools.querySelector(`[aria-label="${name}"]`), name).not.toBeNull()
    }
    expect(screen.getByRole('textbox', { name: '요구 내용' }).getAttribute('contenteditable')).toBe('true')
  })

  it('read-only, it shows the same body and no toolbar', async () => {
    render(<RichEditor doc={BODY} label="요구 내용" editable={false} />)
    expect(await screen.findByRole('heading', { level: 2, name: '증거금 한도' })).toBeTruthy()
    expect(screen.queryByRole('toolbar')).toBeNull()
    expect(screen.getByRole('textbox', { name: '요구 내용' }).getAttribute('contenteditable')).toBe('false')
  })

  it('without an upload there is no picture button', () => {
    render(<RichEditor doc={BODY} label="요구 내용" editable />)
    expect(screen.queryByRole('button', { name: '그림 넣기' })).toBeNull()
  })

  it('a pasted screenshot is uploaded to the item and goes into the body as attachment:<id>', async () => {
    const upload = vi.fn().mockResolvedValue(41)
    const onCommit = vi.fn()
    render(<RichEditor doc={BODY} label="요구 내용" editable upload={upload} onCommit={onCommit} />)
    expect(screen.getByRole('button', { name: '그림 넣기' })).toBeTruthy()
    const box = screen.getByRole('textbox', { name: '요구 내용' })
    pasteImage(box, new File([new Uint8Array([137, 80, 78, 71])], 'image.png', { type: 'image/png' }))
    await waitFor(() => expect(onCommit).toHaveBeenCalled())
    const sent: File = upload.mock.calls[0][0]
    expect(sent.name).toMatch(/^스크린샷 \d{4}-\d{2}-\d{2} \d{6}\.png$/)
    const doc = onCommit.mock.calls.at(-1)![0] as RichNode
    const images = doc.content!.filter((n) => n.type === 'image').map((n) => n.attrs?.src)
    expect(images.sort()).toEqual(['attachment:41', 'attachment:9'])
    expect(screen.getAllByRole('img').map((i) => i.getAttribute('src'))).toContain('/api/attachments/41')
  })

  it('text typed after a pasted screenshot goes on a line below it', async () => {
    const upload = vi.fn().mockResolvedValue(41)
    const onCommit = vi.fn()
    const first: RichNode = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '지금 화면입니다.' }] }] }
    render(<RichEditor doc={first} label="요구 내용" editable upload={upload} onCommit={onCommit} />)
    const box = screen.getByRole('textbox', { name: '요구 내용' }) as HTMLElement & { editor: Editor }
    box.editor.commands.focus('end')
    pasteImage(box, new File([new Uint8Array([137, 80, 78, 71])], 'image.png', { type: 'image/png' }))
    await waitFor(() => expect(box.querySelector('img')).not.toBeNull())
    box.editor.commands.insertContent('조회 기간을 늘려 주세요.')
    expect((box.editor.getJSON() as RichNode).content!.map((n) => [n.type, n.content?.map((t) => t.text).join('') ?? n.attrs?.src])).toEqual([
      ['paragraph', '지금 화면입니다.'],
      ['image', 'attachment:41'],
      ['paragraph', '조회 기간을 늘려 주세요.'],
    ])
  })

  it('a paste with text is a paste of text: no upload', () => {
    const upload = vi.fn().mockResolvedValue(41)
    render(<RichEditor doc={BODY} label="요구 내용" editable upload={upload} />)
    const event = new Event('paste', { bubbles: true, cancelable: true })
    const file = new File([new Uint8Array([1])], 'x.png', { type: 'image/png' })
    Object.defineProperty(event, 'clipboardData', {
      value: { getData: (t: string) => (t === 'text/plain' ? 'Word 에서 복사한 글' : ''), items: [{ kind: 'file', getAsFile: () => file }], files: [file], types: ['text/plain', 'Files'] },
    })
    screen.getByRole('textbox', { name: '요구 내용' }).dispatchEvent(event)
    expect(upload).not.toHaveBeenCalled()
  })

  it('pasted text that is clearly markdown goes in converted; ordinary text with # and - goes in as it was typed', async () => {
    render(<RichEditor doc={null} label="요구 내용" editable />)
    const box = screen.getByRole('textbox', { name: '요구 내용' })
    const editor = (box as HTMLElement & { editor: Editor }).editor
    pasteText(box, '## 기능\n\n- **저장**\n- 취소\n\n| 버튼 | 동작 |\n| --- | --- |\n| 저장 | 저장합니다 |')
    expect(await screen.findByRole('heading', { level: 2, name: '기능' })).toBeTruthy()
    expect(editor.getJSON().content!.map((n) => n.type)).toEqual(['heading', 'bulletList', 'table'])
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual(['저장', '취소'])
    expect(box.querySelector('strong')?.textContent).toBe('저장')

    editor.commands.setContent({ type: 'doc', content: [{ type: 'paragraph' }] })
    pasteText(box, '#1 요청 - 확인\n- 오늘 3시까지')
    await new Promise((r) => setTimeout(r, 20))
    expect(editor.getJSON().content).toEqual([
      { type: 'paragraph', content: [{ type: 'text', text: '#1 요청 - 확인' }] },
      { type: 'paragraph', content: [{ type: 'text', text: '- 오늘 3시까지' }] },
    ])
  })

  it('an upload the server refuses says why and leaves the body as it was', async () => {
    const { ApiError } = await import('../api/http')
    const upload = vi.fn().mockRejectedValue(new ApiError(413, 'FILE_TOO_LARGE', '파일이 너무 큽니다. 200MB까지 올릴 수 있습니다.'))
    const onError = vi.fn()
    const onCommit = vi.fn()
    render(<RichEditor doc={BODY} label="요구 내용" editable upload={upload} onError={onError} onCommit={onCommit} />)
    pasteImage(screen.getByRole('textbox', { name: '요구 내용' }), new File([new Uint8Array([1])], 'big.png', { type: 'image/png' }))
    await waitFor(() => expect(onError).toHaveBeenCalledWith('파일이 너무 큽니다. 200MB까지 올릴 수 있습니다.'))
    expect(onCommit).not.toHaveBeenCalled()
  })

  it('a body that changes elsewhere shows, and the same body with its keys in another order changes nothing', async () => {
    const { rerender } = render(<RichEditor doc={BODY} label="요구 내용" editable />)
    await screen.findByRole('heading', { name: '증거금 한도' })
    rerender(<RichEditor doc={{ type: 'doc', content: [{ content: [{ text: '바뀐 제목', type: 'text' }], attrs: { level: 1 }, type: 'heading' }] }}
      label="요구 내용" editable />)
    expect(await screen.findByRole('heading', { level: 1, name: '바뀐 제목' })).toBeTruthy()
  })

  it('a change not yet committed is kept from another edit, put back by Esc, and committed when the editor goes away', async () => {
    const onCommit = vi.fn()
    const { rerender, unmount } = render(<RichEditor doc={BODY} label="요구 내용" editable onCommit={onCommit} />)
    const box = screen.getByRole('textbox', { name: '요구 내용' })
    const editor = (box as HTMLElement & { editor: Editor }).editor
    await screen.findByRole('heading', { name: '증거금 한도' })

    editor.commands.insertContentAt(0, { type: 'paragraph', content: [{ type: 'text', text: '덧붙임' }] })
    rerender(<RichEditor doc={{ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '남의 수정' }] }] }}
      label="요구 내용" editable onCommit={onCommit} />)
    expect(box.textContent).toContain('덧붙임')
    expect(box.textContent).not.toContain('남의 수정')

    fireEvent.keyDown(box, { key: 'Escape' })
    expect(box.textContent).toBe('남의 수정')
    expect(onCommit).not.toHaveBeenCalled()

    editor.commands.insertContentAt(0, { type: 'paragraph', content: [{ type: 'text', text: '마지막' }] })
    unmount()
    expect(onCommit).toHaveBeenCalledTimes(1)
    expect(onCommit.mock.calls[0][0].content.map((n: RichNode) => n.content?.[0]?.text)).toEqual(['마지막', '남의 수정'])
  })

  it('reads what a grid cell typed once the body is shown, and puts it at its end', async () => {
    const read = vi.fn(() => '월말')
    render(<RichEditor doc={BODY} label="요구 내용" editable typed={read} />)
    const box = screen.getByRole('textbox', { name: '요구 내용' })
    await waitFor(() => expect(box.textContent).toMatch(/월말$/))
    expect(read).toHaveBeenCalledTimes(1)
  })

  describe('what is typed is kept without leaving the body', () => {
    const typed = async (onCommit: (d: RichNode) => void, onDirty?: (d: boolean) => void) => {
      render(<RichEditor doc={BODY} label="요구 내용" editable onCommit={onCommit} onDirty={onDirty} />)
      await screen.findByRole('heading', { name: '증거금 한도' })
      const box = screen.getByRole('textbox', { name: '요구 내용' })
      ;(box as HTMLElement & { editor: Editor }).editor.commands.insertContentAt(0, { type: 'paragraph', content: [{ type: 'text', text: '월말 기준' }] })
      return box
    }

    it('saves once typing has stopped for a second', async () => {
      const onCommit = vi.fn()
      const dirty: boolean[] = []
      await typed(onCommit, (d) => dirty.push(d))
      expect(onCommit).not.toHaveBeenCalled()
      expect(dirty).toEqual([true])
      await waitFor(() => expect(onCommit).toHaveBeenCalledTimes(1), { timeout: 2000 })
      expect(onCommit.mock.calls[0][0].content[0].content[0].text).toBe('월말 기준')
      expect(dirty).toEqual([true, false])
    })

    it('saves at once when the page is hidden or closed', async () => {
      const onCommit = vi.fn()
      await typed(onCommit)
      window.dispatchEvent(new Event('pagehide'))
      expect(onCommit).toHaveBeenCalledTimes(1)
    })

    it('saves at once when the tab goes out of sight', async () => {
      const onCommit = vi.fn()
      await typed(onCommit)
      const state = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
      document.dispatchEvent(new Event('visibilitychange'))
      state.mockRestore()
      expect(onCommit).toHaveBeenCalledTimes(1)
    })

    it('asks before the page is left with text not yet saved, and sends it meanwhile', async () => {
      const onCommit = vi.fn()
      await typed(onCommit)
      const leave = new Event('beforeunload', { cancelable: true })
      window.dispatchEvent(leave)
      expect(leave.defaultPrevented).toBe(true)
      expect(onCommit).toHaveBeenCalledTimes(1)
      const again = new Event('beforeunload', { cancelable: true })
      window.dispatchEvent(again)
      expect(again.defaultPrevented).toBe(false)
    })
  })
})

describe('RichEditor with pictureGone', () => {
  afterEach(cleanup)

  it('a picture whose file cannot be loaded reads as the placeholder instead of a broken image', async () => {
    render(<RichEditor doc={BODY} label="요구 내용" editable={false} pictureGone="삭제된 그림" />)
    const img = await screen.findByRole('img', { name: '화면' })
    expect(img.getAttribute('src')).toBe('/api/attachments/9')
    fireEvent.error(img)
    expect(screen.queryByRole('img')).toBeNull()
    expect(screen.getByText('삭제된 그림')).toBeTruthy()
    expect(screen.getByRole('heading', { level: 2, name: '증거금 한도' })).toBeTruthy()
  })
})
