import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useState, type ReactNode } from 'react'
import { MemoryRouter, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '../api/http'
import type { ItemDto, SessionUser } from '../api/types'
import { attachmentApi } from '../attachments/api'
import type { AttachmentView } from '../attachments/types'
import { AuthProvider } from '../auth/AuthContext'
import { BizProvider } from '../biz/BizContext'
import { homeApi } from '../home/api'
import { platform } from '../platform'
import { resetLookups } from '../lookups'
import { resetMetaCache } from '../meta'
import type { ListSnapshot, ListStore } from '../sync/ListStore'
import { DetailPanel, type DetailTab } from './DetailPanel'
import { TEST_META } from './testing'

vi.mock('../doc/DocTab', () => ({
  DocTab: ({ item, focus }: { item: ItemDto; focus?: number | null }) => <p>{item.code}의 문서{focus ? ` · 스레드 ${focus}` : ''}</p>,
}))

const ITEM: ItemDto = {
  id: 5, type: 'SCREEN', code: 'SCR-5', name: '주문 화면', bizId: 3, systemId: null, origin: 'CURRENT', ownerId: null, ownerIds: [], status: '작성중',
  parentId: null, sortKey: 'a', fields: {}, version: 1, createdBy: 1, updatedBy: 1, updatedAt: '2026-11-24T00:00:00Z',
}
const ME: SessionUser = { id: 8, login: 'ba1', displayName: '김민준', role: 'BA', roleLabel: 'BA', bizIds: [3], mustChangePassword: false, capabilities: [] }

/** What DetailPanel reads of its store: one loaded item, no links, no counts. */
function fakeStore(flags = 0, item = ITEM, counts: Record<string, number> = {}): ListStore {
  const snap = {
    byId: new Map([[5, item]]), links: [], templateVersion: 1, loaded: true, error: null, pending: new Map(), rejected: new Map(),
    commentCounts: new Map(Object.keys(counts).length ? [[5, counts]] : []), attachmentCounts: new Map(), impactCounts: new Map(flags > 0 ? [[5, flags]] : []), analysis: new Map(),
  } as unknown as ListSnapshot
  return {
    type: item.type, subscribe: () => () => {}, getSnapshot: () => snap, applyBatch: () => 'op',
    watchComments: () => () => {}, watchAttachments: () => () => {}, watchFlow: () => () => {},
  } as unknown as ListStore
}

function setup(tab: DetailTab | null, mode: 'drawer' | 'page' = 'drawer', flags = 0, pinned = false, item = ITEM, me = ME, withDocument = false,
  more: { counts?: Record<string, number>; thread?: number; home?: ReactNode } = {}) {
  vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
    if (path === '/api/auth/me') return structuredClone(me)
    if (withDocument && path.startsWith(`/api/projects/1/templates/${item.type}?`)) {
      return { type: item.type, version: 1, statuses: ['작성중'], fields: [], document: true }
    }
    if (path === '/api/items/5/flow') {
      return {
        itemId: 5, status: '작성중', actions: [], round: null,
        impact: { reasons: [{ source: { ...ITEM, id: 9, code: 'TBL-9', type: 'TABLE' }, by: { id: 8, name: '김민준' }, at: ITEM.updatedAt }], canAck: true },
      }
    }
    throw new Error(`not needed here: ${path}`)
  })
  vi.spyOn(attachmentApi, 'forItem').mockResolvedValue([])
  const seen = vi.spyOn(homeApi, 'seen').mockResolvedValue({ pinned })
  vi.spyOn(homeApi, 'pinned').mockResolvedValue({ pinned })
  const pin =vi.spyOn(homeApi, 'pin').mockImplementation(async (_id: number, on: boolean) => ({ pinned: on }))
  const upload = vi.spyOn(attachmentApi, 'toItem').mockResolvedValue({ id: 1 } as AttachmentView)
  render(
    <MemoryRouter>
      <AuthProvider>
        <BizProvider>
          <DetailPanel store={fakeStore(flags, item, more.counts)} itemId={5} meta={TEST_META} projectId={1} mode={mode} tab={tab} onTab={() => {}}
            onOpen={() => {}} onClose={() => {}} thread={more.thread} home={more.home} />
          <Where />
        </BizProvider>
      </AuthProvider>
    </MemoryRouter>,
  )
  return { upload, seen, pin, panel: screen.getByLabelText('항목 상세') }
}

function Where() {
  const at = useLocation()
  return <p data-testid="where">{at.pathname + at.search}</p>
}

const shot = () => new File([new Uint8Array(4)], 'image.png', { type: 'image/png' })
const clip = (file: File, text = '') => ({
  clipboardData: { getData: (t: string) => (t === 'text/plain' ? text : ''), files: [file], items: [{ kind: 'file', type: file.type, getAsFile: () => file }] },
})

describe('DetailPanel', () => {
  beforeEach(() => {
    resetLookups()
    resetMetaCache()
  })
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('an item of a type without a workflow shows 진행 only while it has 영향확인 flags', async () => {
    setup('info')
    await screen.findByRole('tab', { name: '정보' })
    expect(screen.queryByRole('region', { name: '진행' })).toBeNull()
    cleanup()
    setup('info', 'drawer', 1)
    const strip = await screen.findByRole('region', { name: '진행' })
    expect(within(await within(strip).findByRole('group', { name: '영향확인 필요' })).getByRole('listitem').textContent).toMatch(/^김민준님이 \d{2}-\d{2} \d{2}:\d{2}에 TBL-9를 바꿨습니다\.$/)
  })

  it('a 프로세스명세서 opens on 문서, its first tab; a 화면 opens on 정보, with 문서 after it', async () => {
    const tabs = () => screen.getAllByRole('tab').map((t) => t.textContent)
    setup(null, 'drawer', 0, false, { ...ITEM, type: 'PROCESS', code: 'PRC-5', name: '주문 접수 처리' }, ME, true)
    expect(await screen.findByText('PRC-5의 문서')).toBeTruthy()
    expect(tabs()).toEqual(['문서', '정보', '연결', '댓글', '첨부', '이력'])
    expect(screen.getByRole('tab', { name: '문서' }).getAttribute('aria-selected')).toBe('true')
    cleanup()
    setup(null, 'drawer', 0, false, ITEM, ME, true)
    await waitFor(() => expect(tabs()).toEqual(['정보', '문서', '하위 항목', '연결', '댓글', '첨부', '이력']))
    expect(screen.getByRole('tab', { name: '정보' }).getAttribute('aria-selected')).toBe('true')
  })

  it('문서 counts the open threads on the document\'s text and 댓글 every open thread; a thread a note names goes to the document', async () => {
    setup('document', 'page', 0, false, ITEM, ME, true, { counts: { _doc: 2, _row: 1, name: 1 }, thread: 12 })
    await waitFor(() => expect(screen.getByRole('tab', { name: /^문서/ }).textContent).toBe('문서 2'))
    expect(screen.getByRole('tab', { name: /^댓글/ }).textContent).toBe('댓글 4')
    expect(await screen.findByText('SCR-5의 문서 · 스레드 12')).toBeTruthy()
  })

  it('크게 보기 in the drawer is a link to the item page on the tab it shows, for any type, and the icon beside it opens a new tab; the page has neither', async () => {
    const opened = vi.spyOn(platform, 'openWindow').mockImplementation(() => {})
    setup('info', 'drawer', 0, false, { ...ITEM, type: 'ENTITY', code: 'ENT-5' })
    const tab = within(screen.getByLabelText('항목 상세')).getByRole('button', { name: '새 탭으로 열기' })
    expect(tab.getAttribute('title')).toBe('새 탭으로 열기')
    fireEvent.click(tab)
    expect(opened).toHaveBeenCalledWith('/items/5?tab=info')
    const big = within(screen.getByLabelText('항목 상세')).getByRole('link', { name: '크게 보기' })
    expect(big.getAttribute('href')).toBe('/items/5?tab=info')
    expect(big.getAttribute('title')).toBe('이 항목을 페이지로 엽니다. Ctrl을 누른 채 누르면 새 탭으로 엽니다.')
    expect(screen.queryByRole('button', { name: '새 창' })).toBeNull()
    fireEvent.click(big)
    expect(screen.getByTestId('where').textContent).toBe('/items/5?tab=info')
    cleanup()
    setup('info', 'page')
    await screen.findByRole('tab', { name: '정보' })
    expect(within(screen.getByLabelText('항목 상세')).queryByRole('link', { name: '크게 보기' })).toBeNull()
    expect(within(screen.getByLabelText('항목 상세')).queryByRole('button', { name: '새 탭으로 열기' })).toBeNull()
  })

  it('a page with a 홈 opens on it, before the other tabs, and shows it in the tab', async () => {
    setup(null, 'page', 0, false, ITEM, ME, false, { home: <p>화면의 홈</p> })
    await waitFor(() => expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['홈', '정보', '하위 항목', '연결', '댓글', '첨부', '이력']))
    expect(screen.getByRole('tab', { name: '홈' }).getAttribute('aria-selected')).toBe('true')
    expect(within(screen.getByRole('tabpanel')).getByText('화면의 홈')).toBeTruthy()
  })

  it('a 테이블 shows ERD에서 보기 in the header, to its box on the 물리 ERD; an 엔터티 to the 논리 ERD; a 화면 none', async () => {
    setup('info', 'drawer', 0, false, { ...ITEM, type: 'TABLE', code: 'TBL-5' })
    expect(within(screen.getByLabelText('항목 상세')).getByRole('link', { name: 'ERD에서 보기' }).getAttribute('href')).toBe('/erd/physical?focus=5')
    cleanup()
    setup('info', 'page', 0, false, { ...ITEM, type: 'ENTITY', code: 'ENT-5' })
    expect(within(screen.getByLabelText('항목 상세')).getByRole('link', { name: 'ERD에서 보기' }).getAttribute('href')).toBe('/erd/logical?focus=5')
    cleanup()
    setup('info')
    expect(within(screen.getByLabelText('항목 상세')).queryByRole('link', { name: 'ERD에서 보기' })).toBeNull()
  })

  it('명세 in the header opens the item\'s 개발 명세, in the drawer and on the item page', async () => {
    setup('info')
    fireEvent.click(within(screen.getByLabelText('항목 상세')).getByRole('link', { name: '명세' }))
    expect(screen.getByTestId('where').textContent).toBe('/items/5/spec')
    cleanup()
    setup('info', 'page')
    fireEvent.click(within(screen.getByLabelText('항목 상세')).getByRole('link', { name: '명세' }))
    expect(screen.getByTestId('where').textContent).toBe('/items/5/spec')
  })

  it('작성 계속 in the header reopens the 현업\'s own 작성중 requirement in 요구사항 쓰기; never another\'s, nor one past 작성중', async () => {
    const draft = { ...ITEM, type: 'BIZ_REQ', code: 'REQ-H-5', createdBy: 8 }
    const biz = { ...ME, role: 'BUSINESS' as const, bizIds: [] }
    setup('info', 'drawer', 0, false, draft, biz)
    const head = () => within(screen.getByLabelText('항목 상세'))
    const link = await head().findByRole('link', { name: '작성 계속' })
    expect(link.getAttribute('href')).toBe('/write/5')
    for (const [item, user] of [[{ ...draft, status: '제출' }, biz], [{ ...draft, createdBy: 1 }, ME], [{ ...draft, createdBy: 1 }, biz]] as const) {
      cleanup()
      setup('info', 'drawer', 0, false, item, user)
      await head().findByRole('link', { name: '명세' })
      await new Promise((r) => setTimeout(r, 0))
      expect(head().queryByRole('link', { name: '작성 계속' }), `${item.status} ${user.role} ${item.createdBy}`).toBeNull()
    }
  })

  it('the drawer marks its item seen after it stayed open 1.5 s, the page at once; 고정 beside 명세 pins and unpins it', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const { seen, pin, panel } = setup('info')
    expect(seen).not.toHaveBeenCalled()
    act(() => vi.advanceTimersByTime(1500))
    expect(seen).toHaveBeenCalledWith(5)
    vi.useRealTimers()
    const button = await within(panel).findByRole('button', { name: '고정', pressed: false })
    const header = within(panel).getByRole('link', { name: '명세' }).parentElement!
    expect(header.contains(button)).toBe(true)
    fireEvent.click(button)
    expect(pin).toHaveBeenLastCalledWith(5, true)
    await within(panel).findByRole('button', { name: '고정', pressed: true })
    fireEvent.click(within(panel).getByRole('button', { name: '고정' }))
    expect(pin).toHaveBeenLastCalledWith(5, false)
    await within(panel).findByRole('button', { name: '고정', pressed: false })
    cleanup()

    const again = setup('info', 'page', 0, true)
    expect(again.seen).toHaveBeenCalledWith(5)
    expect(await within(again.panel).findByRole('button', { name: '고정', pressed: true })).toBeTruthy()
  })

  it('on 첨부, a paste right after the tab was clicked (the tab button has the focus) attaches the clipboard\'s files', async () => {
    const { upload, panel } = setup('attachments')
    await screen.findByText(/파일을 끌어다 놓거나 붙여넣기/) // signed in: the tab takes files
    const tab = within(panel).getByRole('tab', { name: '첨부' })
    const file = shot()
    await act(async () => fireEvent.paste(tab, clip(file)))
    expect(upload).toHaveBeenCalledWith(5, file)
    // Anywhere else in the panel too (its header, the panel itself, which takes the focus a click leaves on it).
    expect(panel.tabIndex).toBe(-1)
    await act(async () => fireEvent.paste(panel, clip(shot())))
    await act(async () => fireEvent.paste(within(panel).getByRole('heading'), clip(shot())))
    expect(upload).toHaveBeenCalledTimes(3)
    // Text on the clipboard is a paste of text: nothing attached.
    await act(async () => fireEvent.paste(tab, clip(shot(), '글')))
    expect(upload).toHaveBeenCalledTimes(3)
  })

  it('the same on the item page', async () => {
    const { upload, panel } = setup('attachments', 'page')
    await screen.findByText(/파일을 끌어다 놓거나 붙여넣기/)
    await act(async () => fireEvent.paste(within(panel).getByRole('tab', { name: '첨부' }), clip(shot())))
    expect(upload).toHaveBeenCalledTimes(1)
  })

  it('on another tab a paste attaches nothing', async () => {
    const { upload, panel } = setup('links')
    await waitFor(() => expect(within(panel).getByRole('tab', { name: '연결' }).getAttribute('aria-selected')).toBe('true'))
    await act(async () => fireEvent.paste(within(panel).getByRole('tab', { name: '첨부' }), clip(shot())))
    expect(upload).not.toHaveBeenCalled()
  })

  it('the 담당 BA named in a 현업 요구사항\'s 진행 줄 opens 댓글 with a new comment that @-names them', async () => {
    const req: ItemDto = { ...ITEM, type: 'BIZ_REQ', code: 'REQ-H-5', name: '마감 알림', status: '분석중', createdBy: 8 }
    vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
      if (path === '/api/auth/me') return structuredClone({ ...ME, role: 'BUSINESS' })
      if (path === '/api/items/5/flow') {
        return {
          itemId: 5, status: '분석중', actions: [], round: null, impact: { reasons: [], canAck: false }, progress: {
            itemId: 5, status: '분석중', submittedAt: '2026-11-20T01:00:00Z', statusAt: '2026-11-21T01:00:00Z',
            analyst: { user: { id: 3, name: 'd1ba006' }, since: '2026-11-21T01:00:00Z' }, ba: [], rejection: null, changedAt: '2026-11-21T01:00:00Z',
          },
        }
      }
      return []
    })
    vi.spyOn(homeApi, 'seen').mockResolvedValue({ pinned: false })
    vi.spyOn(homeApi, 'pinned').mockResolvedValue({ pinned: false })
    function Panel() {
      const [tab, setTab] = useState<DetailTab | null>('info')
      return <DetailPanel store={fakeStore(0, req)} itemId={5} meta={TEST_META} projectId={1} mode="page" tab={tab} onTab={setTab} onOpen={() => {}} />
    }
    render(<MemoryRouter><AuthProvider><BizProvider><Panel /></BizProvider></AuthProvider></MemoryRouter>)
    const line = await screen.findByRole('group', { name: '진행 줄' })
    fireEvent.click(within(line).getByRole('button', { name: 'd1ba006' }))
    expect(screen.getByRole('tab', { name: '댓글' }).getAttribute('aria-selected')).toBe('true')
    const box = (await screen.findByRole('textbox', { name: '새 댓글' })) as HTMLTextAreaElement
    expect(box.value).toBe('@d1ba006 ')
  })

  it('검토 완료 on the strip keeps it, saying who reviewed, though the item\'s mark leaves the list', async () => {
    let reviewed = false
    vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
      if (path === '/api/auth/me') return structuredClone(ME)
      if (path === '/api/items/5/analysis') {
        return { unreviewed: !reviewed, run: '현행 분석 2026-12-01', reviewedAt: reviewed ? '2026-12-02T01:00:00Z' : null, reviewedBy: reviewed ? '김민준' : null,
          fields: ['fields.content'], proposals: {}, document: false, canReview: true }
      }
      throw new Error(`not needed here: ${path}`)
    })
    vi.spyOn(attachmentApi, 'forItem').mockResolvedValue([])
    vi.spyOn(homeApi, 'seen').mockResolvedValue({ pinned: false })
    vi.spyOn(homeApi, 'pinned').mockResolvedValue({ pinned: false })
    const listeners = new Set<() => void>()
    let snap = {
      byId: new Map([[5, ITEM]]), links: [], templateVersion: 1, loaded: true, error: null, pending: new Map(), rejected: new Map(),
      commentCounts: new Map(), attachmentCounts: new Map(), impactCounts: new Map(), analysis: new Map([[5, { unreviewed: true, proposals: {} }]]),
    } as unknown as ListSnapshot
    const store = {
      type: 'SCREEN', subscribe: (l: () => void) => { listeners.add(l); return () => listeners.delete(l) }, getSnapshot: () => snap, applyBatch: () => 'op',
      watchComments: () => () => {}, watchAttachments: () => () => {}, watchFlow: () => () => {},
    } as unknown as ListStore
    render(
      <MemoryRouter>
        <AuthProvider>
          <BizProvider>
            <DetailPanel store={store} itemId={5} meta={TEST_META} projectId={1} mode="drawer" tab={null} onTab={() => {}} onOpen={() => {}} onClose={() => {}} />
          </BizProvider>
        </AuthProvider>
      </MemoryRouter>,
    )
    const strip = await screen.findByRole('region', { name: '현행 분석' })
    await within(strip).findByText('AI 작성 · 검토 전')
    // the server's review: the list's mark goes, as ListStore drops a mark with nothing left to show
    reviewed = true
    act(() => {
      snap = { ...snap, analysis: new Map() } as ListSnapshot
      listeners.forEach((l) => l())
    })
    await waitFor(() => expect(screen.getByRole('region', { name: '현행 분석' }).textContent).toContain('검토 완료 · 김민준'))
  })
})

