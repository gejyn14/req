import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { Editor } from '@tiptap/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '../api/http'
import type { ItemDto } from '../api/types'
import { noteItems, resetLookups } from '../lookups'
import { resetMetaCache } from '../meta'
import { platform } from '../platform'
import { RichEditor } from './RichEditor'
import type { RichNode } from './value'

beforeAll(() => {
  const rect = { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON: () => ({}) }
  Range.prototype.getClientRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] }) as unknown as DOMRectList
  Range.prototype.getBoundingClientRect = () => rect as DOMRect
  document.elementFromPoint = () => null
})

const SCREENS = [
  { id: 21, type: 'SCREEN', code: 'SCR-0021', name: '로그인 화면', origin: 'NEW', status: '작성중', bizId: 3 },
  { id: 22, type: 'SCREEN', code: 'SCR-0022', name: '로그인 이력 조회', origin: 'NEW', status: '검토중', bizId: 3 },
]
const USERS = [
  { id: 7, login: 'dev1', displayName: '박개발', department: '개발팀', active: true },
  { id: 8, login: 'dev2', displayName: '박설계', department: '설계팀', active: true },
]
const META = { itemTypes: [{ code: 'SCREEN', label: '화면' }, { code: 'BA_REQ', label: 'BA 요구사항' }], linkTypes: [], roles: [], fieldTypes: [], build: 'x' }

let refs: Record<number, (typeof SCREENS)[number]>
let refCalls: string[]

beforeEach(() => {
  refs = { 21: SCREENS[0], 22: SCREENS[1] }
  refCalls = []
  vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
    const url = new URL(path, 'http://x')
    if (url.pathname === '/api/projects/1/search') {
      const q = url.searchParams.get('q') ?? ''
      return { items: SCREENS.filter((s) => s.name.includes(q) || s.code.includes(q)).map((item) => ({ item, parentCode: null, snippet: '' })), comments: [] }
    }
    if (url.pathname === '/api/users' && url.searchParams.has('q')) return USERS.filter((u) => u.displayName.includes(url.searchParams.get('q')!))
    if (url.pathname === '/api/users') return USERS
    if (url.pathname === '/api/meta') return META
    if (url.pathname === '/api/projects/1/items/refs') {
      refCalls.push(url.searchParams.get('ids')!)
      return url.searchParams.get('ids')!.split(',').map(Number).flatMap((id) => (refs[id] ? [refs[id]] : []))
    }
    throw new Error(`unexpected ${path}`)
  })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  resetLookups()
  resetMetaCache()
})

function editorOf(box: HTMLElement): Editor {
  return (box as HTMLElement & { editor: Editor }).editor
}

function open(props: Partial<Parameters<typeof RichEditor>[0]> = {}) {
  render(
    <MemoryRouter>
      <RichEditor doc={null} label="요구 내용" editable projectId={1} {...props} />
    </MemoryRouter>,
  )
  const box = screen.getByRole('textbox', { name: '요구 내용' })
  return { box, editor: editorOf(box) }
}

const GONE_ITEM_TEXT = '삭제된 항목'
const chipsOf = (doc: RichNode): RichNode[] => [doc, ...(doc.content ?? []).flatMap(chipsOf)].filter((n) => n.type.endsWith('Mention'))

describe('# and @ in a body', () => {
  it('# opens the item picker, filters as one types, moves by keys, and Enter puts in a chip of the item', async () => {
    const onChange = vi.fn()
    const { box, editor } = open({ onChange })
    act(() => {
      editor.commands.insertContent('화면 #')
    })
    const picker = await screen.findByRole('listbox', { name: '항목 선택' })
    expect(picker.textContent).toContain('코드나 이름')

    act(() => {
      editor.commands.insertContent('로그인')
    })
    await waitFor(() => expect(within(picker).getAllByRole('option')).toHaveLength(2))
    const first = within(picker).getAllByRole('option')[0]
    expect(first.textContent).toContain('SCR-0021')
    expect(first.textContent).toContain('로그인 화면')
    expect(first.textContent).toContain('화면')
    expect(first.textContent).toContain('작성중')
    expect(first.getAttribute('aria-selected')).toBe('true')

    act(() => {
      editor.commands.insertContent(' 이')
    })
    await waitFor(() => expect(screen.queryByRole('listbox', { name: '항목 선택' })).toBeNull()) // a space ends the query

    act(() => {
      const at = editor.state.selection.from
      editor.commands.deleteRange({ from: at - 2, to: at })
    })
    const again = await screen.findByRole('listbox', { name: '항목 선택' })
    await waitFor(() => expect(within(again).getAllByRole('option')).toHaveLength(2))
    fireEvent.keyDown(box, { key: 'ArrowDown' })
    await waitFor(() => expect(within(again).getAllByRole('option')[1].getAttribute('aria-selected')).toBe('true'))
    fireEvent.keyDown(box, { key: 'Enter' })

    await waitFor(() => expect(screen.queryByRole('listbox', { name: '항목 선택' })).toBeNull())
    const doc = editor.getJSON() as RichNode
    expect(chipsOf(doc)).toEqual([{ type: 'itemMention', attrs: { id: 22, label: 'SCR-0022 로그인 이력 조회' } }])
    expect(onChange).toHaveBeenCalled()
    const chip = await within(box).findByRole('link', { name: /SCR-0022/ })
    expect(chip.textContent).toContain('로그인 이력 조회')
    expect(chip.textContent).toContain('검토중')
  })

  it('## is a heading being typed: no picker opens for it', async () => {
    const { editor } = open()
    act(() => {
      editor.commands.insertContent('#')
    })
    await screen.findByRole('listbox', { name: '항목 선택' })
    act(() => {
      editor.commands.insertContent('#')
    })
    await waitFor(() => expect(screen.queryByRole('listbox', { name: '항목 선택' })).toBeNull())
  })

  it('@ opens the user picker over /api/users?q=, a click picks, and Esc closes it without taking the text back', async () => {
    const onCommit = vi.fn()
    const { box, editor } = open({ onCommit })
    act(() => {
      editor.commands.insertContent('확인 @박')
    })
    const picker = await screen.findByRole('listbox', { name: '사용자 선택' })
    await waitFor(() => expect(within(picker).getAllByRole('option')).toHaveLength(2))
    expect(picker.textContent).toContain('개발팀')
    fireEvent.mouseDown(within(picker).getAllByRole('option')[1])
    await waitFor(() => expect(chipsOf(editor.getJSON() as RichNode)).toEqual([{ type: 'userMention', attrs: { id: 8, label: '박설계' } }]))
    expect(within(box).getByText('@박설계')).toBeTruthy()

    act(() => {
      editor.commands.insertContent('@박')
    })
    await screen.findByRole('listbox', { name: '사용자 선택' })
    const outside = vi.fn()
    box.parentElement!.parentElement!.addEventListener('keydown', outside)
    fireEvent.keyDown(box, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('listbox', { name: '사용자 선택' })).toBeNull())
    expect(outside).not.toHaveBeenCalled() // a dialog around the body stays open
    expect(box.textContent).toContain('@박') // the first Esc only closes the picker
    expect(chipsOf(editor.getJSON() as RichNode)).toHaveLength(1)
  })

  it('no key picks while a Korean IME composition is open', async () => {
    const { box, editor } = open()
    act(() => {
      editor.commands.insertContent('#로그')
    })
    const picker = await screen.findByRole('listbox', { name: '항목 선택' })
    await waitFor(() => expect(within(picker).getAllByRole('option')).toHaveLength(2))
    fireEvent.compositionStart(box)
    fireEvent.keyDown(box, { key: 'Enter', isComposing: true, keyCode: 229 })
    expect(chipsOf(editor.getJSON() as RichNode)).toEqual([])
    expect(screen.getByRole('listbox', { name: '항목 선택' })).toBeTruthy()
    fireEvent.compositionEnd(box)
  })
})

const BODY: RichNode = {
  type: 'doc',
  content: [{
    type: 'paragraph',
    content: [
      { type: 'itemMention', attrs: { id: 21, label: 'SCR-0021 옛 이름' } },
      { type: 'text', text: ' 와 ' },
      { type: 'itemMention', attrs: { id: 99, label: 'SCR-0099 지운 화면' } },
      { type: 'text', text: ' 확인 ' },
      { type: 'userMention', attrs: { id: 7, label: '옛 이름' } },
    ],
  }],
}

describe('chips', () => {
  it('show the live code, name and status, never what the writer saw; a missing item reads 삭제된 항목; one call for every chip', async () => {
    render(
      <MemoryRouter>
        <RichEditor doc={BODY} label="본문" editable={false} projectId={1} />
        <RichEditor doc={BODY} label="또 다른 본문" editable={false} projectId={1} />
      </MemoryRouter>,
    )
    const box = screen.getByRole('textbox', { name: '본문' })
    const chip = await within(box).findByRole('link', { name: /SCR-0021/ })
    expect(chip.getAttribute('href')).toBe('/items/21')
    expect(chip.textContent).toContain('로그인 화면')
    expect(chip.textContent).toContain('작성중')
    expect(box.textContent).not.toContain('옛 이름')
    expect(await within(box).findByText('삭제된 항목')).toBeTruthy()
    expect(await within(box).findByText('@박개발')).toBeTruthy()
    expect(refCalls).toEqual(['21,99'])
  })

  it('in an old version, each chip names the item and person as they were then, today\'s name on hover where it differs', async () => {
    const AT = '2026-11-20T01:00:00.000Z'
    const base = vi.mocked(api.get).getMockImplementation()!
    vi.mocked(api.get).mockImplementation(async (path: string) => {
      const url = new URL(path, 'http://x')
      if (url.pathname === '/api/projects/1/items/refs' && url.searchParams.get('at') === AT) {
        // 21 had its old name then, 99 (deleted since) was there, 22 was made since
        return [{ ...SCREENS[0], name: '옛 로그인 화면', status: '작성중' }, { id: 99, type: 'SCREEN', code: 'SCR-0099', name: '지운 화면', status: '작성중' }]
      }
      if (url.pathname === '/api/users/names' && url.searchParams.get('at') === AT) return [{ id: 7, name: '박개발 (전)' }]
      return base(path)
    })
    const body: RichNode = { type: 'doc', content: [{ type: 'paragraph', content: [...BODY.content![0].content!,
      { type: 'text', text: ' ' }, { type: 'itemMention', attrs: { id: 22, label: 'SCR-0022 로그인 이력 조회' } },
      { type: 'text', text: ' ' }, { type: 'userMention', attrs: { id: 8, label: '박설계' } }] }] }
    render(
      <MemoryRouter>
        <RichEditor doc={body} label="그때 본문" editable={false} projectId={1} asOf={AT} />
      </MemoryRouter>,
    )
    const box = screen.getByRole('textbox', { name: '그때 본문' })
    const renamed = await within(box).findByRole('link', { name: /옛 로그인 화면/ })
    expect(renamed.title).toBe('지금 이름: SCR-0021 로그인 화면')
    expect(renamed.getAttribute('href')).toBe('/items/21')
    const gone = await within(box).findByText(/지운 화면/)
    expect(gone.title, 'there then, deleted since').toBe('지금은 삭제된 항목')
    expect(gone.hasAttribute('href')).toBe(false)
    const made = await within(box).findByText(GONE_ITEM_TEXT)
    expect(made.title, 'not there then').toBe('지금 이름: SCR-0022 로그인 이력 조회')
    const person = await within(box).findByText('@박개발 (전)')
    expect(person.title).toBe('지금 이름: 박개발')
    const kept = await within(box).findByText('@박설계')
    expect(kept.hasAttribute('title'), 'the same name now').toBe(false)
  })

  it('a chip shows the new name once the item is renamed', async () => {
    render(
      <MemoryRouter>
        <RichEditor doc={BODY} label="본문" editable={false} projectId={1} />
      </MemoryRouter>,
    )
    const box = screen.getByRole('textbox', { name: '본문' })
    await within(box).findByRole('link', { name: /로그인 화면/ })
    const renamed = { ...SCREENS[0], name: '통합 로그인 화면', sortKey: 'a', fields: {}, version: 2, ownerId: null, systemId: null, parentId: null,
      createdBy: 1, updatedBy: 1, updatedAt: '' } as ItemDto
    act(() => noteItems(1, new Map([[21, renamed]])))
    expect(await within(box).findByRole('link', { name: /통합 로그인 화면/ })).toBeTruthy()
  })

  it('a click on a chip opens the item: in place when the body is read, in another window while it is written', async () => {
    const openWindow = vi.spyOn(platform, 'openWindow').mockImplementation(() => {})
    render(
      <MemoryRouter initialEntries={['/items/5']}>
        <Routes>
          <Route path="/items/5" element={<RichEditor doc={BODY} label="본문" editable={false} projectId={1} />} />
          <Route path="/items/21" element={<p>열린 항목</p>} />
        </Routes>
      </MemoryRouter>,
    )
    fireEvent.click(await within(screen.getByRole('textbox', { name: '본문' })).findByRole('link', { name: /SCR-0021/ }))
    expect(await screen.findByText('열린 항목')).toBeTruthy()
    expect(openWindow).not.toHaveBeenCalled()
    cleanup()

    const { box } = open({ doc: BODY })
    fireEvent.click(await within(box).findByRole('link', { name: /SCR-0021/ }))
    expect(openWindow).toHaveBeenCalledWith('/items/21')
    expect(box.isConnected).toBe(true)
  })
})
