import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from '../api/http'
import type { InboxPage, NotificationView, Todo } from '../api/types'
import type { MsgOf, SocketState } from '../sync/SyncSocket'
import { BellView } from './Bell'

const P = 1

class FakeSocket {
  private inbox = new Set<(m: MsgOf<'inbox'>) => void>()
  private states = new Set<(s: SocketState) => void>()
  on(_t: 'inbox', h: (m: MsgOf<'inbox'>) => void): () => void {
    this.inbox.add(h)
    return () => void this.inbox.delete(h)
  }
  onState(h: (s: SocketState) => void): () => void {
    this.states.add(h)
    return () => void this.states.delete(h)
  }
  push(project: number, unread: number) {
    act(() => this.inbox.forEach((h) => h({ t: 'inbox', project, unread })))
  }
  state(s: SocketState) {
    act(() => this.states.forEach((h) => h(s)))
  }
}

function note(id: number, over: Partial<NotificationView> = {}): NotificationView {
  return {
    id, kind: 'CHANGE', item: { id: 100 + id, type: 'SCREEN', code: `SCR-${id}`, name: `화면 ${id}` },
    summary: `김민준님이 SCR-${id} 내용을 바꿨습니다`, count: 1, at: '2026-11-25T01:00:00Z', read: false, opens: 'history', thread: null, changes: null, ...over,
  }
}

const TODO: Todo = {
  confirm: [{ item: { id: 7, type: 'BA_REQ', code: 'REQ-B-7', name: '증거금 계산' }, requestedBy: { id: 2, name: '김민준' }, requestedAt: '2026-11-25T02:00:00Z' }],
  recheck: [{
    source: { id: 12, type: 'TABLE', code: 'TBL-0012', name: '고객' }, by: { id: 2, name: '김민준' }, at: '2026-11-25T03:00:00Z', count: 37,
    items: [{ id: 30, type: 'PROGRAM', code: 'PGM-30', name: '조회' }, { id: 31, type: 'PROGRAM', code: 'PGM-31', name: '저장' }],
    summary: null,
  }],
}

function Where() {
  const l = useLocation()
  return <p data-testid="at">{l.pathname + l.search + l.hash}</p>
}

function mount(pages: Record<string, InboxPage>, opts: { unread?: number; todo?: Todo; at?: string } = {}) {
  const get = vi.spyOn(api, 'get').mockImplementation((path: string) => {
    if (path === `/api/projects/${P}/notifications/unread`) return Promise.resolve({ unread: opts.unread ?? 3 })
    if (path === `/api/projects/${P}/todo`) return Promise.resolve(opts.todo ?? TODO)
    const page = pages[path]
    return page ? Promise.resolve(page) : Promise.reject(new Error(`unexpected ${path}`))
  })
  const post = vi.spyOn(api, 'post').mockResolvedValue(undefined)
  const socket = new FakeSocket()
  render(
    <MemoryRouter initialEntries={[opts.at ?? '/lists/SCREEN']}>
      <BellView projectId={P} socket={socket} />
      <Routes>
        <Route path="*" element={<Where />} />
      </Routes>
    </MemoryRouter>,
  )
  return { get, post, socket }
}

const FIRST = `/api/projects/${P}/notifications`

async function openPanel() {
  fireEvent.click(await screen.findByRole('button', { name: /알림/ }))
  return screen.findByRole('dialog', { name: '알림' })
}

describe('Bell', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('shows the unread count, takes each push for its project, and asks again after a reconnect', async () => {
    const { get, socket } = mount({}, { unread: 3 })
    const bell = await screen.findByRole('button', { name: '알림 3건 읽지 않음' })
    expect(within(bell).getByText('3')).toBeTruthy()

    socket.push(P, 4)
    expect(screen.getByRole('button', { name: '알림 4건 읽지 않음' })).toBeTruthy()
    socket.push(2, 9)
    expect(screen.getByRole('button', { name: '알림 4건 읽지 않음' })).toBeTruthy()
    socket.push(P, 0)
    expect(screen.getByRole('button', { name: '알림' }).querySelector('.bellcount')).toBeNull()

    get.mockClear()
    socket.state('closed')
    socket.state('open')
    expect(await screen.findByRole('button', { name: '알림 3건 읽지 않음' })).toBeTruthy()
    expect(get).toHaveBeenCalledWith(`/api/projects/${P}/notifications/unread`)
  })

  it('lists the notifications newest first by 50, and a click marks it read and opens its 댓글 or, for a change, its 변경 이력', async () => {
    const page1 = { items: [note(1, { kind: 'MENTION', opens: 'comments', summary: '김민준님이 언급했습니다' }), note(2)], next: 'c1', unread: 2 }
    const page2 = { items: [note(3, { read: true })], next: null, unread: 2 }
    const { post } = mount({ [FIRST]: page1, [`${FIRST}?before=c1`]: page2 })
    const panel = await openPanel()

    const rows = await within(panel).findAllByRole('listitem')
    expect(rows.map((r) => r.textContent)).toEqual([expect.stringContaining('김민준님이 언급했습니다'), expect.stringContaining('SCR-2 내용을 바꿨습니다')])
    fireEvent.click(within(panel).getByRole('button', { name: '더 보기' }))
    expect(await within(panel).findByText(/SCR-3 내용을 바꿨습니다/)).toBeTruthy()
    expect(within(panel).queryByRole('button', { name: '더 보기' })).toBeNull()

    fireEvent.click(within(panel).getByText('김민준님이 언급했습니다'))
    await vi.waitFor(() => expect(screen.getByTestId('at').textContent).toBe('/items/101?tab=comments'))
    expect(post).toHaveBeenCalledWith('/api/notifications/1/read')
    expect(screen.queryByRole('dialog', { name: '알림' })).toBeNull()

    const again = await openPanel()
    fireEvent.click(await within(again).findByText(/SCR-2 내용을 바꿨습니다/))
    await vi.waitFor(() => expect(screen.getByTestId('at').textContent).toBe('/items/102?tab=history'))
  })

  it('in 영향확인 대기 the change opens on its 변경 이력, and each of my items on its page', async () => {
    mount({ [FIRST]: { items: [], next: null, unread: 0 } })
    const panel = await openPanel()
    fireEvent.click(within(panel).getByRole('tab', { name: /영향확인 대기/ }))
    const group = await within(panel).findByRole('group', { name: /TBL-0012/ })
    fireEvent.click(within(group).getByRole('button', { name: /TBL-0012/ }))
    await vi.waitFor(() => expect(screen.getByTestId('at').textContent).toBe('/items/12?tab=history'))
    const again = await openPanel()
    fireEvent.click(within(again).getByRole('tab', { name: /영향확인 대기/ }))
    fireEvent.click(within(await within(again).findByRole('group', { name: /TBL-0012/ })).getByRole('button', { name: /PGM-30/ }))
    await vi.waitFor(() => expect(screen.getByTestId('at').textContent).toBe('/items/30'))
  })

  it('an ASSIGNED note that counts several items opens 내 담당 항목 on the home; one that counts one opens its item', async () => {
    const many = note(6, { kind: 'ASSIGNED', opens: 'my-items', count: 300, summary: '김민준님이 나를 항목 300개의 담당자로 정했습니다' })
    const one = note(7, { kind: 'ASSIGNED', opens: 'item', summary: '김민준님이 나를 SCR-7의 담당자로 정했습니다' })
    const { post } = mount({ [FIRST]: { items: [many, one], next: null, unread: 2 } })
    const panel = await openPanel()
    fireEvent.click(await within(panel).findByText('김민준님이 나를 항목 300개의 담당자로 정했습니다'))
    await vi.waitFor(() => expect(screen.getByTestId('at').textContent).toBe('/#my-items'))
    expect(post).toHaveBeenCalledWith('/api/notifications/6/read')

    fireEvent.click(await within(await openPanel()).findByText('김민준님이 나를 SCR-7의 담당자로 정했습니다'))
    await vi.waitFor(() => expect(screen.getByTestId('at').textContent).toBe('/items/107'))
  })

  it('모두 읽음 marks every notification read', async () => {
    const { post } = mount({ [FIRST]: { items: [note(1), note(2)], next: null, unread: 2 } })
    const panel = await openPanel()
    await within(panel).findAllByRole('listitem')
    fireEvent.click(within(panel).getByRole('button', { name: '모두 읽음' }))
    await vi.waitFor(() => expect(post).toHaveBeenCalledWith(`/api/projects/${P}/notifications/read-all`))
    await vi.waitFor(() => expect(within(panel).getAllByRole('listitem').every((r) => !r.classList.contains('unread'))).toBe(true))
  })

  it('확인 대기 lists what waits for my answer and opens it', async () => {
    mount({ [FIRST]: { items: [], next: null, unread: 0 } }, { unread: 0 })
    const panel = await openPanel()
    fireEvent.click(await within(panel).findByRole('tab', { name: '확인 대기 1' }))
    const row = await within(panel).findByText('REQ-B-7')
    expect(within(panel).getByText(/김민준/)).toBeTruthy()
    fireEvent.click(row)
    await vi.waitFor(() => expect(screen.getByTestId('at').textContent).toBe('/items/7'))
  })

  it('영향확인 대기 groups my items by the change, and its 영향확인 완료 clears the group; an IMPACT note leads there', async () => {
    const impact = note(5, { kind: 'IMPACT', opens: 'recheck', item: TODO.recheck[0].source, summary: 'TBL-0012가 바뀌었습니다. 내 항목 37개를 다시 보세요', count: 37 })
    const { post, get } = mount({ [FIRST]: { items: [impact], next: null, unread: 1 } })
    const panel = await openPanel()
    fireEvent.click(await within(panel).findByText('TBL-0012가 바뀌었습니다. 내 항목 37개를 다시 보세요'))
    await vi.waitFor(() => expect(post).toHaveBeenCalledWith('/api/notifications/5/read'))
    expect(within(panel).getByRole('tab', { name: '영향확인 대기 37', selected: true })).toBeTruthy()

    const group = await within(panel).findByRole('group', { name: /TBL-0012/ })
    expect(within(group).getByText('내 항목 37개')).toBeTruthy()
    expect(within(group).getByText('PGM-30')).toBeTruthy()
    expect(within(group).getByText(/외 35개/)).toBeTruthy()

    get.mockClear()
    fireEvent.click(within(group).getByRole('button', { name: '37개 다 봤음 · 영향확인 완료' }))
    await vi.waitFor(() => expect(post).toHaveBeenCalledWith('/api/impact/sources/12/ack'))
    await vi.waitFor(() => expect(get).toHaveBeenCalledWith(`/api/projects/${P}/todo`))
  })

  it('an IMPACT note and its 영향확인 대기 group say what the change did, in the same words', async () => {
    const said = 'C0 길이: 없음 → 20, C1 길이: 10 → 20'
    const impact = note(6, { kind: 'IMPACT', opens: 'recheck', item: TODO.recheck[0].source, summary: 'TBL-0012가 바뀌었습니다. 내 항목 37개를 다시 보세요', changes: said })
    mount({ [FIRST]: { items: [impact], next: null, unread: 1 } }, { todo: { ...TODO, recheck: [{ ...TODO.recheck[0], summary: said }] } })
    const panel = await openPanel()
    expect(await within(panel).findByText(said)).toBeTruthy()
    fireEvent.click(within(panel).getByText('TBL-0012가 바뀌었습니다. 내 항목 37개를 다시 보세요'))
    const group = await within(panel).findByRole('group', { name: /TBL-0012/ })
    expect(within(group).getByText(said)).toBeTruthy()
  })

  it('a link with ?inbox=recheck or ?inbox=confirm opens the panel on that list, and the address drops it', async () => {
    mount({ [FIRST]: { items: [], next: null, unread: 0 } }, { at: '/?inbox=recheck' })
    const panel = await screen.findByRole('dialog', { name: '알림' })
    expect(within(panel).getByRole('tab', { name: /영향확인 대기/, selected: true })).toBeTruthy()
    await vi.waitFor(() => expect(screen.getByTestId('at').textContent).toBe('/'))
    cleanup()

    mount({ [FIRST]: { items: [], next: null, unread: 0 } }, { at: '/?inbox=confirm' })
    const again = await screen.findByRole('dialog', { name: '알림' })
    expect(within(again).getByRole('tab', { name: /확인 대기/, selected: true }).textContent).toMatch(/^확인 대기/)
  })
})
