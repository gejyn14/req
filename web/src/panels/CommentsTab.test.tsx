import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '../api/http'
import type { ItemDto } from '../api/types'
import { attachmentApi } from '../attachments/api'
import type { AttachmentView } from '../attachments/types'
import type { CommentView, ThreadView } from '../comments/types'
import { platform } from '../platform'
import type { ColumnDef } from '../grid/columns'
import { testUser } from '../grid/testing'
import { resetLookups } from '../lookups'
import { CommentsPanel } from './CommentsPanel'
import { CommentsTab } from './CommentsTab'

const ITEM: ItemDto = {
  id: 5, type: 'SCREEN', code: 'SCR-5', name: '주문 화면', bizId: 3, systemId: null, origin: 'CURRENT', ownerId: null, ownerIds: [], status: '작성중',
  parentId: null, sortKey: 'a', fields: {}, version: 1, createdBy: 1, updatedBy: 1, updatedAt: '2026-11-24T00:00:00Z',
}
const COLS: ColumnDef[] = [
  { key: 'rowNum', label: '#', kind: 'core', readOnly: true, required: false, width: 56 },
  { key: 'code', label: '화면ID', kind: 'core', readOnly: false, required: false, width: 100 },
  { key: 'name', label: '화면명', kind: 'core', readOnly: false, required: false, width: 100 },
  { key: 'fields.content', label: '화면 내용', kind: 'field', fieldType: 'LONG_TEXT', readOnly: false, required: false, width: 100 },
  { key: 'link:USES:out', label: '사용', kind: 'link', readOnly: true, required: false, width: 100 },
]
/** ba1, assigned to the item's 업무. */
const ME = testUser(3, 'BA')
const USERS = [
  { id: 3, login: 'ba1', displayName: '김민준', department: '증거금운영팀', active: true },
  { id: 4, login: 'dev1', displayName: '박개발', department: '증거금개발팀', active: true },
]

function comment(id: number, threadId: number, authorId: number, body: string | null, over: Partial<CommentView> = {}): CommentView {
  return {
    id, threadId, authorId, body, mentions: [], createdAt: '2026-11-24T01:00:00Z', editedAt: null, deleted: body === null, attachments: [], ...over,
  }
}

function thread(id: number, field: string | null, comments: CommentView[], over: Partial<ThreadView> = {}): ThreadView {
  return {
    id, item: { id: 5, type: 'SCREEN', code: 'SCR-5', name: '주문 화면' }, field, anchor: null, resolvedAt: null, resolvedBy: null, createdBy: 3,
    createdAt: '2026-11-24T01:00:00Z', lastActivityAt: '2026-11-24T01:00:00Z', comments, ...over,
  }
}

/** ListStore.watchComments over a fake socket: `fire(id)` is a comments message for that item. */
function watcher() {
  const cbs = new Set<(id: number) => void>()
  return {
    watch: (cb: (id: number) => void) => {
      cbs.add(cb)
      return () => void cbs.delete(cb)
    },
    fire: (id: number) => cbs.forEach((cb) => cb(id)),
    get size() {
      return cbs.size
    },
  }
}

function routeGets(routes: Record<string, unknown>) {
  return vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
    if (path in routes) return structuredClone(routes[path])
    throw new Error(`unexpected GET ${path}`)
  })
}

describe('CommentsTab', () => {
  beforeEach(() => resetLookups())
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  const threads = [
    thread(1, 'name', [comment(10, 1, 4, null), comment(11, 1, 3, '@[옛이름](user:4) 이름 확인해 주세요')]),
    thread(2, null, [comment(20, 2, 4, '행 전체 의견')], { resolvedAt: '2026-11-24T02:00:00Z', resolvedBy: 3 }),
  ]

  it('shows open threads, then resolved ones; deleted comments as such; mentions with the current name', async () => {
    routeGets({ '/api/items/5/comments': threads, '/api/users': USERS })
    render(<CommentsTab item={ITEM} columns={COLS} watch={watcher().watch} projectId={1} me={ME} />)
    const open = await screen.findByRole('article', { name: '댓글 스레드 · 화면명' })
    expect(within(open).getByText('삭제된 댓글입니다')).toBeTruthy()
    await waitFor(() => expect(within(open).getByText('@박개발')).toBeTruthy())
    expect(open.textContent).not.toContain('옛이름')
    // Only my own live comment can be edited or deleted.
    expect(within(open).getAllByRole('button', { name: '수정' })).toHaveLength(1)
    const resolved = screen.getByRole('article', { name: '댓글 스레드 · 행 전체' })
    expect(within(resolved).getByText('해결됨')).toBeTruthy()
    expect(within(resolved).getByRole('button', { name: '다시 열기' })).toBeTruthy()
    expect(screen.getAllByRole('article').map((a) => a.getAttribute('aria-label'))).toEqual(['댓글 스레드 · 화면명', '댓글 스레드 · 행 전체'])
  })

  it('opened for the open threads of one place (질문 N of the 명세): those alone, then all on asking (D1 concern 4)', async () => {
    const at = [
      thread(1, 'name', [comment(10, 1, 4, '이름은 무엇인가요?')]),
      thread(2, 'name', [comment(20, 2, 4, '이름 길이는요?')]),
      thread(3, 'fields.content', [comment(30, 3, 4, '내용 질문')]),
      thread(4, 'name', [comment(40, 4, 4, '지난 질문')], { resolvedAt: '2026-11-24T02:00:00Z', resolvedBy: 3 }),
    ]
    routeGets({ '/api/items/5/comments': at, '/api/users': USERS })
    render(<CommentsTab item={ITEM} columns={COLS} watch={watcher().watch} projectId={1} me={ME} openAt="name" />)
    await screen.findByText('이름은 무엇인가요?')
    expect(screen.getAllByRole('article').map((a) => within(a).getByText(/요\?$/).textContent)).toEqual(['이름은 무엇인가요?', '이름 길이는요?'])
    expect(screen.getByText(/의 열린 질문/).textContent).toBe('화면명의 열린 질문 2개만 봅니다. 모든 댓글 보기')
    fireEvent.click(screen.getByRole('button', { name: '모든 댓글 보기' }))
    expect(screen.getAllByRole('article')).toHaveLength(4)
  })

  it('opened for one open thread: that thread, its reply box open', async () => {
    routeGets({ '/api/items/5/comments': [thread(1, null, [comment(10, 1, 4, '행 질문')]), thread(2, 'name', [comment(20, 2, 4, '이름 질문')])], '/api/users': USERS })
    render(<CommentsTab item={ITEM} columns={COLS} watch={watcher().watch} projectId={1} me={ME} openAt="_row" />)
    const only = await screen.findByRole('article', { name: '댓글 스레드 · 행 전체' })
    expect(screen.getAllByRole('article')).toHaveLength(1)
    expect(document.activeElement).toBe(within(only).getByRole('textbox', { name: '답글 입력' }))
  })

  it('lists a thread on the document\'s text as 문서, with the words it was made on', async () => {
    const onText = thread(3, null, [comment(30, 3, 3, '기준을 적어 주세요')], {
      anchor: { kind: 'range', start: 'AQLSj4P5BgIA', end: 'AQLSj4P5Bgr/', quote: '주문일자는 영업일 기준으로' },
    })
    routeGets({ '/api/items/5/comments': [onText], '/api/users': USERS })
    render(<CommentsTab item={ITEM} columns={COLS} watch={watcher().watch} projectId={1} me={ME} />)
    const card = await screen.findByRole('article', { name: '댓글 스레드 · 문서' })
    expect(within(card).getByText('주문일자는 영업일 기준으로')).toBeTruthy()
    expect(within(card).getByText('기준을 적어 주세요')).toBeTruthy()
  })

  it('해결 and 다시 열기 for the thread\'s starter and for who may edit the item; the others read and reply', async () => {
    const resolveButtons = async () => {
      const cards = await screen.findAllByRole('article')
      return cards.map((a) => within(a).queryByRole('button', { name: /^(해결|다시 열기)$/ })?.textContent ?? null)
    }
    // Thread 1 started by 3 (ba1), thread 2 by 4 (dev1).
    const two = [thread(1, 'name', [comment(11, 1, 3, '확인')]), thread(2, null, [comment(20, 2, 4, '의견')], { createdBy: 4, resolvedAt: '2026-11-24T02:00:00Z' })]
    routeGets({ '/api/items/5/comments': two, '/api/users': USERS })
    const viewer = render(<CommentsTab item={ITEM} columns={COLS} watch={watcher().watch} projectId={1} me={testUser(20, 'VIEWER')} />)
    expect(await resolveButtons()).toEqual([null, null])
    expect(screen.getAllByRole('button', { name: '답글' })).toHaveLength(1) // the open thread
    viewer.unmount()

    const outsider = render(<CommentsTab item={ITEM} columns={COLS} watch={watcher().watch} projectId={1} me={testUser(4, 'DEV', [9])} />)
    expect(await resolveButtons()).toEqual([null, '다시 열기'])
    outsider.unmount()

    render(<CommentsTab item={ITEM} columns={COLS} watch={watcher().watch} projectId={1} me={testUser(4, 'DEV')} />)
    expect(await resolveButtons()).toEqual(['해결', '다시 열기'])
  })

  it('opened for a cell (Shift+F2): a focused composer anchored to it; it posts, reloads, and Esc closes it', async () => {
    const get = routeGets({ '/api/items/5/comments': [], '/api/users': USERS })
    const post = vi.spyOn(api, 'post').mockResolvedValue(thread(3, 'fields.content', [comment(30, 3, 3, '내용 확인')]))
    render(<CommentsTab item={ITEM} columns={COLS} watch={watcher().watch} projectId={1} me={ME} compose={{ field: 'fields.content', key: 1 }} />)
    const box = await screen.findByLabelText('새 댓글')
    expect(document.activeElement).toBe(box)
    expect((screen.getByLabelText('댓글 대상') as HTMLSelectElement).value).toBe('fields.content')
    expect([...(screen.getByLabelText('댓글 대상') as HTMLSelectElement).options].map((o) => o.text)).toEqual(['행 전체', '화면ID', '화면명', '화면 내용'])
    fireEvent.change(box, { target: { value: '내용 확인' } })
    await act(async () => {
      fireEvent.keyDown(box, { key: 'Enter', ctrlKey: true })
    })
    expect(post).toHaveBeenCalledWith('/api/items/5/comments', { field: 'fields.content', body: '내용 확인' })
    await waitFor(() => expect(get.mock.calls.filter(([p]) => p === '/api/items/5/comments')).toHaveLength(2))
    expect(screen.queryByLabelText('새 댓글')).toBeNull() // posted: closed

    fireEvent.click(screen.getByRole('button', { name: '댓글 쓰기' }))
    const again = screen.getByLabelText('새 댓글')
    expect((screen.getByLabelText('댓글 대상') as HTMLSelectElement).value).toBe('')
    fireEvent.keyDown(again, { key: 'Escape' })
    expect(screen.queryByLabelText('새 댓글')).toBeNull()
  })

  it('a comment\'s files: images as thumbnails, the others by name; a new thread\'s files go to its first comment', async () => {
    const att = (id: number, fileName: string, contentType: string): AttachmentView => ({
      id, itemId: null, commentId: 11, fileName, contentType, size: 10, uploadedBy: 3, uploadedAt: '2026-11-24T01:00:00Z', removedAt: null, removedBy: null,
    })
    const withFiles = [thread(1, null, [comment(11, 1, 3, '첨부 봐 주세요', { attachments: [att(7, '화면.png', 'image/png'), att(8, '정의서.hwp', 'application/octet-stream')] })])]
    routeGets({ '/api/items/5/comments': withFiles, '/api/users': USERS })
    const download = vi.spyOn(platform, 'download').mockImplementation(() => {})
    render(<CommentsTab item={ITEM} columns={COLS} watch={watcher().watch} projectId={1} me={ME} compose={{ field: null, key: 1 }} />)
    const card = await screen.findByRole('article', { name: '댓글 스레드 · 행 전체' })
    const files = within(card).getByRole('list', { name: '댓글 첨부 파일' })
    expect(files.querySelector('img')?.getAttribute('src')).toBe('/api/attachments/7')
    fireEvent.click(within(files).getByRole('button', { name: '정의서.hwp 열기' }))
    expect(download).toHaveBeenCalledWith('/api/attachments/8', '정의서.hwp')

    vi.spyOn(api, 'post').mockResolvedValue(thread(3, null, [comment(30, 3, 3, '새 글')]))
    const upload = vi.spyOn(attachmentApi, 'toComment').mockResolvedValue(att(9, '붙임.png', 'image/png'))
    const box = screen.getByLabelText('새 댓글')
    const shot = new File([new Uint8Array(4)], '붙임.png', { type: 'image/png' })
    fireEvent.paste(box, { clipboardData: { getData: () => '', files: [shot], items: [{ kind: 'file', type: 'image/png', getAsFile: () => shot }] } })
    fireEvent.change(box, { target: { value: '새 글' } })
    await act(async () => fireEvent.keyDown(box, { key: 'Enter', ctrlKey: true }))
    expect(upload).toHaveBeenCalledWith(30, shot)
    await waitFor(() => expect(screen.queryByLabelText('새 댓글')).toBeNull())
  })

  it('loads again on every comments message for the item (a reply leaves the counts as they were), not for others', async () => {
    const get = routeGets({ '/api/items/5/comments': [], '/api/users': USERS })
    const w = watcher()
    const { unmount } = render(<CommentsTab item={ITEM} columns={COLS} watch={w.watch} projectId={1} me={ME} />)
    const loads = () => get.mock.calls.filter(([p]) => p === '/api/items/5/comments').length
    await waitFor(() => expect(loads()).toBe(1))
    act(() => w.fire(6))
    act(() => w.fire(5))
    await waitFor(() => expect(loads()).toBe(2))
    act(() => w.fire(5))
    await waitFor(() => expect(loads()).toBe(3))
    unmount()
    expect(w.size).toBe(0)
  })
})

describe('CommentsPanel', () => {
  beforeEach(() => resetLookups())
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('열림 / 해결됨 / 나를 부른 댓글; threads of rows not in the list are left out; a click picks the thread', async () => {
    const gone = { ...thread(8, null, [comment(80, 8, 3, '지운 행')]), item: { id: 99, type: 'SCREEN', code: 'SCR-99', name: '없음' } }
    const open = thread(1, 'name', [comment(11, 1, 3, '@[x](user:4) 확인'), comment(12, 1, 4, '네')])
    const get = routeGets({
      '/api/users': USERS,
      '/api/projects/1/threads?type=SCREEN&state=open': [open, gone],
      '/api/projects/1/threads?type=SCREEN&state=resolved': [],
      '/api/projects/1/threads?type=SCREEN&mentioned=me': [open],
    })
    const onPick = vi.fn()
    const w = watcher()
    render(<CommentsPanel projectId={1} type="SCREEN" columns={COLS} items={new Map([[5, ITEM]])} watch={w.watch} onPick={onPick}
      onClose={vi.fn()} />)
    const panel = screen.getByRole('complementary', { name: '댓글' })
    const entry = await within(panel).findByRole('button', { name: /SCR-5/ })
    expect(entry.textContent).toContain('화면명')
    expect(entry.textContent).toContain('답글 1')
    expect(within(panel).queryByText(/SCR-99/)).toBeNull()

    fireEvent.click(within(panel).getByRole('tab', { name: '해결됨' }))
    await within(panel).findByText('댓글이 없습니다.')
    fireEvent.click(within(panel).getByRole('tab', { name: '나를 부른 댓글' }))
    await within(panel).findByRole('button', { name: /SCR-5/ })
    expect(get).toHaveBeenCalledWith('/api/projects/1/threads?type=SCREEN&mentioned=me')
    fireEvent.click(within(panel).getByRole('button', { name: /SCR-5/ }))
    expect(onPick).toHaveBeenCalledWith(open)

    // Comments messages (a burst of them) load the shown tab once more, after they settle.
    const mentioned = () => get.mock.calls.filter(([p]) => p === '/api/projects/1/threads?type=SCREEN&mentioned=me').length
    const before = mentioned()
    act(() => {
      w.fire(5)
      w.fire(7)
    })
    await waitFor(() => expect(mentioned()).toBe(before + 1))
  })
})
