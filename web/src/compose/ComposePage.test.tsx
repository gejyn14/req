import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { Slice } from '@tiptap/pm/model'
import type { Editor } from '@tiptap/react'
import { Link, MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, ApiError } from '../api/http'
import type { ItemDto, ResolvedTemplate, SessionUser } from '../api/types'
import { attachmentApi } from '../attachments/api'
import type { AttachmentView } from '../attachments/types'
import { AuthProvider } from '../auth/AuthContext'
import { BizProvider } from '../biz/BizContext'
import { NotifyProvider } from '../sync/SyncContext'
import * as metaModule from '../meta'
import { TEST_META } from '../panels/testing'
import type { SimilarItem } from './api'
import { ComposePage } from './ComposePage'

beforeAll(() => {
  // ProseMirror measures the selection to scroll it into view; jsdom has no layout.
  const rect = { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON: () => ({}) }
  Range.prototype.getClientRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] }) as unknown as DOMRectList
  Range.prototype.getBoundingClientRect = () => rect as DOMRect
  document.elementFromPoint = () => null
})

const BIZ: SessionUser = { id: 7, login: 'biz1', displayName: '최현업', role: 'BUSINESS', roleLabel: '현업', bizIds: [], mustChangePassword: false, capabilities: [] }
const TEMPLATE: ResolvedTemplate = {
  type: 'BIZ_REQ', version: 1, statuses: ['작성중', '제출', '분석중', '반영완료', '반려'],
  fields: [
    { key: 'content', label: '요구 내용', type: 'RICH_TEXT', options: {}, required: true, bizId: null, help: '바라는 것을 누가 읽어도 알게 쓰세요.' },
    { key: 'requester_dept', label: '요청 부서', type: 'TEXT', options: {}, required: false, bizId: null, help: '팀 이름까지 쓰세요.' },
    { key: 'desired_date', label: '희망 일자', type: 'DATE', options: {}, required: false, bizId: null },
  ],
}
const SIMILAR: SimilarItem[] = [
  { id: 30, type: 'BIZ_REQ', code: 'REQ-H-30', name: '증거금 한도 초과 알림', status: '제출', bizId: 3, score: 0.61 },
  { id: 31, type: 'BA_REQ', code: 'REQ-B-31', name: '한도 초과 시 알림 발송', status: '작성중', bizId: 4, score: 0.4 },
]
const saved = (over: Partial<ItemDto> = {}): ItemDto => ({
  id: 12, type: 'BIZ_REQ', code: 'REQ-H-12', name: '증거금 한도 초과 알림', bizId: 3, systemId: null, origin: 'NEW', ownerId: null, ownerIds: [],
  status: '작성중', parentId: null, sortKey: 'a', fields: {}, version: 1, createdBy: 7, updatedBy: 7, updatedAt: '2026-11-26T00:00:00Z',
  ...over,
})

let items: Record<number, ItemDto>
let similarCalls: string[]

function mockApi(user: SessionUser = BIZ) {
  similarCalls = []
  vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
    if (path === '/api/auth/me') return structuredClone(user)
    if (path === '/api/projects') return [{ id: 1, code: 'P', name: '원장' }]
    if (path === '/api/projects/1/biz') return [{ id: 3, code: 'SI', name: '증거금', active: true }, { id: 4, code: 'SJ', name: '자금', active: true }]
    if (path.startsWith('/api/projects/1/templates/BIZ_REQ?biz=')) return TEMPLATE
    if (path.startsWith('/api/projects/1/items/similar?')) {
      similarCalls.push(path)
      return SIMILAR
    }
    const m = path.match(/^\/api\/items\/(\d+)$/)
    if (m && items[Number(m[1])]) return items[Number(m[1])]
    throw new Error(`not needed here: ${path}`)
  })
  return vi.spyOn(api, 'post').mockImplementation(async (path: string, body?: unknown) => {
    if (path === '/api/projects/1/batch') {
      const b = body as { creates?: unknown[] }
      return b.creates ? { batchId: 'b', createdIds: [12], rejected: [], changed: [saved()] } : { batchId: 'b', createdIds: [], rejected: [], changed: [saved()] }
    }
    if (path === '/api/items/12/flow') return { itemId: 12, status: '제출', actions: [], round: null, impact: { reasons: [], canAck: false } }
    throw new Error(`not needed here: ${path}`)
  })
}

function Where() {
  return <p data-testid="at">{useLocation().pathname}</p>
}

function mount(at = '/write') {
  render(
    <MemoryRouter initialEntries={[at]}>
      <AuthProvider>
        <BizProvider>
          <Routes>
            <Route path="/write" element={<ComposePage />} />
            <Route path="/write/:id" element={<ComposePage />} />
            <Route path="*" element={null} />
          </Routes>
          <Where />
        </BizProvider>
      </AuthProvider>
    </MemoryRouter>,
  )
}

const at = () => screen.getByTestId('at').textContent
const field = (label: string) => screen.getByLabelText(new RegExp(`^${label}( \\*)?$`)) as HTMLInputElement
const body = () => screen.getByRole('textbox', { name: '요구 내용' }) as HTMLElement & { editor: Editor }
const write = (text: string) => act(() => {
  body().editor.commands.insertContent({ type: 'paragraph', content: [{ type: 'text', text }] })
})
const batches = (post: ReturnType<typeof mockApi>) => post.mock.calls.filter(([p]) => p === '/api/projects/1/batch').map(([, b]) => b)

async function ready() {
  await screen.findByRole('textbox', { name: '요구 내용' })
  await waitFor(() => expect(vi.mocked(api.get).mock.calls.some(([p]) => p === '/api/projects/1/biz')).toBe(true))
  await act(async () => {})
}

/** Chooses an 업무 in the form's 업무 box by its name. */
async function chooseBiz(name: string) {
  act(() => field('업무').focus())
  fireEvent.click(await screen.findByRole('option', { name }))
}

describe('ComposePage', () => {
  beforeEach(() => {
    items = {}
    vi.spyOn(metaModule, 'loadMeta').mockResolvedValue(TEST_META)
    localStorage.clear()
    sessionStorage.clear()
  })
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('shows the fields of a 현업 요구사항, the required ones marked as the template marks them, and 업무 too', async () => {
    mockApi()
    mount()
    await ready()
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('요구사항 쓰기')
    for (const label of ['요구사항 이름', '업무', '요청 부서', '희망 일자']) expect(field(label)).toBeTruthy()
    const marked = () => [...document.querySelectorAll('.ilabel')].filter((l) => l.querySelector('.req')).map((l) => l.firstChild?.textContent)
    await waitFor(() => expect(marked()).toEqual(['업무', '요구 내용']))
    expect(field('희망 일자').type).toBe('date')
  })

  it('a field\'s 칸 설명 shows under its input, and the input is described by it; a field with none shows no caption', async () => {
    mockApi()
    mount()
    await ready()
    const dept = await screen.findByText('팀 이름까지 쓰세요.')
    expect(dept.className).toBe('fhelp')
    expect(field('요청 부서').getAttribute('aria-describedby')).toBe(dept.id)
    expect(screen.getByText('바라는 것을 누가 읽어도 알게 쓰세요.').className).toBe('fhelp')
    expect(field('희망 일자').getAttribute('aria-describedby')).toBeNull()
    expect(document.querySelectorAll('.fhelp')).toHaveLength(2)
  })

  it('what is written saves itself once typing stops: it creates the requirement, moves to /write/:id, then sends only what changed', async () => {
    const post = mockApi()
    mount()
    await ready()
    expect(screen.queryByRole('button', { name: '저장' })).toBeNull()
    fireEvent.change(field('요구사항 이름'), { target: { value: '증거금 한도 초과 알림' } })
    await chooseBiz('증거금')
    fireEvent.change(field('요청 부서'), { target: { value: '증거금운영팀' } })
    write('한도를 넘으면 담당자에게 알려 주세요.')
    expect(screen.getByRole('status').textContent).toBe('저장 중…')
    expect(batches(post)).toEqual([])

    await waitFor(() => expect(at()).toBe('/write/12'), { timeout: 3000 })
    expect(batches(post)).toEqual([{
      creates: [{
        type: 'BIZ_REQ',
        values: {
          name: '증거금 한도 초과 알림', biz: 3, 'fields.requester_dept': '증거금운영팀',
          'fields.content': { doc: expect.objectContaining({ type: 'doc' }), text: '한도를 넘으면 담당자에게 알려 주세요.' },
        },
      }],
    }])
    expect(await screen.findByText('REQ-H-12')).toBeTruthy()
    expect(screen.getByRole('status').textContent).toMatch(/^저장됨/)

    fireEvent.change(field('요구사항 이름'), { target: { value: '증거금 한도 초과 시 알림' } })
    await waitFor(() => expect(batches(post)).toHaveLength(2), { timeout: 3000 })
    expect(batches(post)[1]).toEqual({ edits: [{ itemId: 12, field: 'name', value: '증거금 한도 초과 시 알림' }] })
    expect(at()).toBe('/write/12')
  })

  it('제출 saves first, takes the 제출 action on 작성중, then says what comes next and offers 새 요구사항 쓰기', async () => {
    const post = mockApi()
    mount()
    await ready()
    fireEvent.change(field('요구사항 이름'), { target: { value: '증거금 한도 초과 알림' } })
    await chooseBiz('증거금')
    write('한도를 넘으면 알려 주세요.')
    fireEvent.click(screen.getByRole('button', { name: '제출' }))

    const done = await screen.findByRole('region', { name: '제출 완료' })
    expect(done.textContent).toContain('REQ-H-12')
    expect(done.textContent).toContain('BA가 분석합니다. 확인요청이 오면 내 할 일에 나타납니다.')
    const calls = post.mock.calls.map(([p]) => p)
    expect(calls).toEqual(['/api/projects/1/batch', '/api/items/12/flow'])
    expect(post.mock.calls[1][1]).toEqual({ action: 'SUBMIT', text: null, seenStatus: '작성중', seenVersion: null })
    expect(within(done).getByRole('link', { name: '상세 보기' }).getAttribute('href')).toBe('/items/12')

    fireEvent.click(within(done).getByRole('button', { name: '새 요구사항 쓰기' }))
    await ready()
    expect(at()).toBe('/write')
    expect(field('요구사항 이름').value).toBe('')
    expect(screen.queryByText('REQ-H-12')).toBeNull()
  })

  it('제출 with a required part empty is the server\'s to refuse: its reason shows and the parts it names are marked until filled', async () => {
    const post = mockApi()
    const refusals = [
      new ApiError(409, 'REFUSED', '필수 항목이 비어 있습니다: 업무, 요구 내용', { missing: ['biz', 'fields.content'] }),
      new ApiError(409, 'REFUSED', '필수 항목이 비어 있습니다: 요청 근거', { missing: ['fields.basis'] }),
    ]
    const batch = post.getMockImplementation()!
    post.mockImplementation(async (path: string, body?: unknown) => {
      if (path === '/api/items/12/flow' && refusals.length) throw refusals.shift()
      return batch(path, body)
    })
    mount()
    await ready()
    fireEvent.change(field('요구사항 이름'), { target: { value: '증거금 한도 초과 알림' } })
    fireEvent.click(screen.getByRole('button', { name: '제출' }))
    expect((await screen.findByRole('alert')).textContent).toBe('필수 항목이 비어 있습니다: 업무, 요구 내용')
    expect(post.mock.calls.map(([p]) => p)).toEqual(['/api/projects/1/batch', '/api/items/12/flow'])
    expect(field('업무').getAttribute('aria-invalid')).toBe('true')

    await chooseBiz('자금')
    expect(field('업무').getAttribute('aria-invalid')).toBeNull()
    write('한도를 넘으면 알려 주세요.')
    fireEvent.click(screen.getByRole('button', { name: '제출' }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('필수 항목이 비어 있습니다: 요청 근거. 상세에서 채우세요.'))
    expect(screen.queryByRole('region', { name: '제출 완료' })).toBeNull()
  })

  it('similar requirements show about 400 ms after the last change, with type, code, name, status and 업무', async () => {
    mockApi()
    mount()
    await ready()
    const aside = screen.getByRole('complementary', { name: '비슷한 요구사항' })
    expect(aside.textContent).toContain('이름이나 내용을 적으면')

    fireEvent.change(field('요구사항 이름'), { target: { value: '증거' } })
    fireEvent.change(field('요구사항 이름'), { target: { value: '증거금 한' } })
    fireEvent.change(field('요구사항 이름'), { target: { value: '증거금 한도 초과' } })
    expect(similarCalls).toEqual([])
    const rows = await within(aside).findAllByRole('listitem')
    expect(similarCalls).toHaveLength(1)
    const q = new URL(similarCalls[0], 'http://x').searchParams
    expect([q.get('types'), q.get('name'), q.get('text'), q.get('exclude')]).toEqual(['BIZ_REQ,BA_REQ', '증거금 한도 초과', '', null])
    expect(rows.map((r) => r.textContent)).toEqual([
      '현업 요구사항REQ-H-30증거금 한도 초과 알림제출 · 증거금',
      'BA 요구사항REQ-B-31한도 초과 시 알림 발송작성중 · 자금',
    ])
    expect(within(rows[0]).getByRole('button', { name: /REQ-H-30/ })).toBeTruthy()
  })

  it('text under 3 characters asks nothing', async () => {
    mockApi()
    mount()
    await ready()
    fireEvent.change(field('요구사항 이름'), { target: { value: '한도' } })
    await new Promise((r) => setTimeout(r, 600))
    expect(similarCalls).toEqual([])
  })

  it('a picture pasted before the first save saves first, then goes up to the new requirement', async () => {
    const post = mockApi()
    const upload = vi.spyOn(attachmentApi, 'toItem').mockResolvedValue({ id: 90 } as AttachmentView)
    mount()
    await ready()
    fireEvent.change(field('요구사항 이름'), { target: { value: '화면 캡처' } })
    const file = new File([new Uint8Array([137, 80, 78, 71])], 'image.png', { type: 'image/png' })
    const event = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'clipboardData', {
      value: { getData: () => '', items: [{ kind: 'file', type: file.type, getAsFile: () => file }], files: [file], types: ['Files'] },
    })
    act(() => {
      body().dispatchEvent(event)
    })
    await waitFor(() => expect(upload).toHaveBeenCalledOnce())
    expect(upload.mock.calls[0][0]).toBe(12)
    expect(batches(post)).toHaveLength(1)
    expect(await screen.findByRole('img')).toHaveProperty('src', expect.stringContaining('/api/attachments/90'))
  })

  it('a file put in 첨부 before the first save saves first, then goes up to the new requirement and is listed', async () => {
    const post = mockApi()
    const sheet = { id: 91, fileName: '정산표.xlsx', contentType: 'application/vnd.ms-excel', size: 2048, uploadedBy: 8, uploadedAt: '2026-11-27T01:00:00Z' }
    const upload = vi.spyOn(attachmentApi, 'toItem').mockResolvedValue(sheet as unknown as AttachmentView)
    vi.spyOn(attachmentApi, 'forItem').mockResolvedValue([sheet as unknown as AttachmentView])
    mount()
    await ready()
    fireEvent.change(field('요구사항 이름'), { target: { value: '정산표 첨부' } })
    const zone = screen.getByRole('region', { name: '첨부' })
    const file = new File([new Uint8Array([80, 75, 3, 4])], '정산표.xlsx', { type: 'application/vnd.ms-excel' })
    fireEvent.change(within(zone).getByLabelText('파일 선택'), { target: { files: [file] } })
    await waitFor(() => expect(upload).toHaveBeenCalledOnce())
    expect(upload.mock.calls[0]).toEqual([12, file])
    expect(batches(post)).toHaveLength(1)
    expect(await within(zone).findByText('정산표.xlsx')).toBeTruthy()
  })

  it('a file that is not a picture dropped on the body goes to 첨부, not into the text', async () => {
    mockApi()
    const upload = vi.spyOn(attachmentApi, 'toItem').mockResolvedValue({ id: 92 } as AttachmentView)
    vi.spyOn(attachmentApi, 'forItem').mockResolvedValue([])
    mount()
    await ready()
    fireEvent.change(field('요구사항 이름'), { target: { value: '끌어 놓기' } })
    const file = new File([new Uint8Array([80, 75, 3, 4])], '내역.xlsx', { type: 'application/vnd.ms-excel' })
    const event = new Event('drop', { bubbles: true, cancelable: true }) as DragEvent
    Object.defineProperty(event, 'dataTransfer', { value: { files: [file], items: [{ kind: 'file', type: file.type, getAsFile: () => file }], types: ['Files'] } })
    // jsdom has no layout, so ProseMirror cannot place a drop and never asks the editor: ask its handleDrop as it would.
    const view = body().editor.view
    act(() => {
      view.someProp('handleDrop', (f) => f(view, event, Slice.empty, false))
    })
    await waitFor(() => expect(upload).toHaveBeenCalledOnce())
    expect(upload.mock.calls[0]).toEqual([12, file])
    expect(screen.queryByRole('img')).toBeNull()
  })

  it('/write/:id goes on writing a 작성중 requirement of the user\'s, and asks the similar list without it', async () => {
    items[12] = saved({ fields: { content: { doc: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '알려 주세요' }] }] }, text: '알려 주세요' }, requester_dept: '운영팀' } })
    const post = mockApi()
    mount('/write/12')
    await ready()
    expect(field('요구사항 이름').value).toBe('증거금 한도 초과 알림')
    expect(field('업무').value).toBe('증거금')
    expect(field('요청 부서').value).toBe('운영팀')
    expect(body().textContent).toContain('알려 주세요')
    expect(screen.getByText('REQ-H-12')).toBeTruthy()
    expect(screen.getByRole('status').textContent).toBe('저장됨')
    await waitFor(() => expect(similarCalls.length).toBeGreaterThan(0))
    expect(new URL(similarCalls[0], 'http://x').searchParams.get('exclude')).toBe('12')

    fireEvent.click(screen.getByRole('button', { name: '제출' }))
    await screen.findByRole('region', { name: '제출 완료' })
    expect(post.mock.calls.map(([p]) => p)).toEqual(['/api/items/12/flow'])
  })

  it('a requirement past 작성중, or one the user may not rewrite, opens in 상세 instead', async () => {
    items[13] = saved({ id: 13, status: '제출' })
    items[14] = saved({ id: 14, createdBy: 99 })
    mockApi()
    mount('/write/13')
    await waitFor(() => expect(at()).toBe('/items/13'))
    cleanup()
    mount('/write/14')
    await waitFor(() => expect(at()).toBe('/items/14'))
  })

  it('leaving with something unsaved saves it', async () => {
    const post = mockApi()
    mount()
    await ready()
    fireEvent.change(field('요구사항 이름'), { target: { value: '떠나기 전에 쓴 것' } })
    cleanup()
    await waitFor(() => expect(batches(post)).toHaveLength(1))
    expect(batches(post)[0]).toEqual({ creates: [{ type: 'BIZ_REQ', values: { name: '떠나기 전에 쓴 것' } }] })
  })

  it('leaving says where the saved draft waits, and coming back opens it', async () => {
    const post = mockApi()
    items[12] = saved({ name: '떠나기 전에 쓴 것' })
    function Away() {
      const navigate = useNavigate()
      return (
        <>
          <Link to="/">내 할 일</Link>
          <button type="button" onClick={() => navigate(-1)}>뒤로</button>
        </>
      )
    }
    render(
      <MemoryRouter initialEntries={['/write']}>
        <AuthProvider>
          <BizProvider>
            <NotifyProvider>
              <Routes>
                <Route path="/write" element={<ComposePage />} />
                <Route path="/write/:id" element={<ComposePage />} />
                <Route path="*" element={null} />
              </Routes>
              <Where />
              <Away />
            </NotifyProvider>
          </BizProvider>
        </AuthProvider>
      </MemoryRouter>,
    )
    await ready()
    fireEvent.change(field('요구사항 이름'), { target: { value: '떠나기 전에 쓴 것' } })
    fireEvent.click(screen.getByRole('link', { name: '내 할 일' }))
    expect(await screen.findByText('작성중으로 저장했습니다. 내 할 일의 작성 계속에서 이어 씁니다.')).toBeTruthy()
    expect(batches(post)).toHaveLength(1)

    fireEvent.click(screen.getByRole('button', { name: '뒤로' }))
    await waitFor(() => expect(at()).toBe('/write/12'))
    await waitFor(() => expect(field('요구사항 이름').value).toBe('떠나기 전에 쓴 것'))
  })

  it('요구사항 쓰기 pressed again after leaving starts a new one', async () => {
    mockApi()
    try {
      sessionStorage.setItem('req.write.left', JSON.stringify({ entry: 'an-older-page', id: 12 }))
    } catch {
      // no storage in this run
    }
    mount('/write')
    await ready()
    expect(at()).toBe('/write')
    expect(field('요구사항 이름').value).toBe('')
  })
})
