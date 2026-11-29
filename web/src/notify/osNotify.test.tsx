import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '../api/http'
import type { NotificationView } from '../api/types'
import { platform, type NotifyPermission } from '../platform'
import type { MsgOf } from '../sync/SyncSocket'
import { noteLink, OsNotifyToggle, setOsNotifyOn, useOsNotify } from './osNotify'

const P = 1
const NOTE: NotificationView = {
  id: 41, kind: 'MENTION', item: { id: 7, type: 'SCREEN', code: 'SCR-7', name: '주문' }, summary: '김민준님이 언급했습니다', count: 1,
  at: '2026-11-25T01:00:00Z', read: false, opens: 'comments', thread: 12, changes: null,
}

class FakeSocket {
  private inbox = new Set<(m: MsgOf<'inbox'>) => void>()
  on(_t: 'inbox', h: (m: MsgOf<'inbox'>) => void): () => void {
    this.inbox.add(h)
    return () => void this.inbox.delete(h)
  }
  onState(): () => void {
    return () => {}
  }
  push(m: Omit<MsgOf<'inbox'>, 't'>) {
    act(() => this.inbox.forEach((h) => h({ t: 'inbox', ...m })))
  }
}

function Where() {
  const l = useLocation()
  return <p data-testid="at">{l.pathname + l.search}</p>
}

function Listener({ socket }: { socket: FakeSocket }) {
  useOsNotify(P, socket)
  return null
}

function mount(opts: { hidden: boolean; permission: NotifyPermission; wanted: boolean }) {
  vi.spyOn(platform, 'pageHidden').mockReturnValue(opts.hidden)
  vi.spyOn(platform, 'notifyPermission').mockReturnValue(opts.permission)
  const notify = vi.spyOn(platform, 'notify').mockImplementation(() => {})
  setOsNotifyOn(opts.wanted)
  const socket = new FakeSocket()
  render(
    <MemoryRouter initialEntries={['/lists/SCREEN']}>
      <Listener socket={socket} />
      <Routes><Route path="*" element={<Where />} /></Routes>
    </MemoryRouter>,
  )
  return { notify, socket }
}

describe('noteLink', () => {
  it('leads where the bell leads: the item, its 댓글 or 문서, 영향확인 대기, or the home 내 담당 항목 for several assignments', () => {
    expect(noteLink({ ...NOTE, opens: 'item' })).toBe('/items/7')
    expect(noteLink({ ...NOTE, kind: 'TEXT_MENTION', opens: 'document', thread: null })).toBe('/items/7?tab=document')
    expect(noteLink({ ...NOTE, opens: 'document' })).toBe('/items/7?tab=document&thread=12')
    expect(noteLink(NOTE)).toBe('/items/7?tab=comments')
    expect(noteLink({ ...NOTE, opens: 'recheck' })).toBe('/?inbox=recheck')
    expect(noteLink({ ...NOTE, kind: 'ASSIGNED', count: 3, opens: 'my-items' })).toBe('/#my-items')
    expect(noteLink({ ...NOTE, kind: 'LINKED', count: 894, opens: 'links' })).toBe('/notes/41')
  })
})

describe('useOsNotify', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    setOsNotifyOn(false)
  })

  it('shows one OS notification per push with a note while the tab is hidden, and a click opens the note and reads it', async () => {
    const { notify, socket } = mount({ hidden: true, permission: 'granted', wanted: true })
    const post = vi.spyOn(api, 'post').mockResolvedValue(undefined)
    socket.push({ project: P, unread: 3, note: NOTE })
    expect(notify).toHaveBeenCalledTimes(1)
    const [title, body, opts] = notify.mock.calls[0]
    expect(title).toBe('김민준님이 언급했습니다')
    expect(body).toBe('SCR-7 주문')
    expect(opts?.tag).toBe('req-note-41')

    act(() => opts!.onClick!())
    expect(screen.getByTestId('at').textContent).toBe('/items/7?tab=comments')
    expect(post).toHaveBeenCalledWith('/api/notifications/41/read')

    socket.push({ project: P, unread: 0 })
    socket.push({ project: 2, unread: 1, note: NOTE })
    expect(notify).toHaveBeenCalledTimes(1)
  })

  it.each([
    { hidden: false, permission: 'granted' as const, wanted: true, why: 'the tab is in view' },
    { hidden: true, permission: 'default' as const, wanted: true, why: 'permission was not given' },
    { hidden: true, permission: 'denied' as const, wanted: true, why: 'permission was refused' },
    { hidden: true, permission: 'granted' as const, wanted: false, why: 'the user did not turn them on' },
  ])('shows none when $why', ({ hidden, permission, wanted }) => {
    const { notify, socket } = mount({ hidden, permission, wanted })
    socket.push({ project: P, unread: 3, note: NOTE })
    expect(notify).not.toHaveBeenCalled()
  })
})

describe('OsNotifyToggle', () => {
  beforeEach(() => setOsNotifyOn(false))
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('asks the browser for permission when turned on, and keeps the choice', async () => {
    vi.spyOn(platform, 'notifyPermission').mockReturnValue('default')
    const ask = vi.spyOn(platform, 'requestNotifyPermission').mockResolvedValue('granted')
    render(<OsNotifyToggle />)
    const box = screen.getByRole('checkbox', { name: '브라우저 알림 받기' }) as HTMLInputElement
    expect(box.checked).toBe(false)
    fireEvent.click(box)
    await vi.waitFor(() => expect(box.checked).toBe(true))
    expect(ask).toHaveBeenCalled()
    cleanup()

    vi.mocked(platform.notifyPermission).mockReturnValue('granted')
    render(<OsNotifyToggle />)
    expect((screen.getByRole('checkbox', { name: '브라우저 알림 받기' }) as HTMLInputElement).checked).toBe(true)
  })

  it('where it cannot be had (not a secure context, or blocked), says so in a short line that opens the why', () => {
    for (const [permission, why] of [['insecure', 'HTTPS로 접속해야 브라우저 알림을 받을 수 있습니다.'], ['denied', '이 사이트의 알림이 차단되어 있습니다. 브라우저 설정에서 허용하세요.']] as const) {
      vi.spyOn(platform, 'notifyPermission').mockReturnValue(permission)
      render(<OsNotifyToggle />)
      expect(screen.queryByRole('checkbox')).toBeNull()
      expect(screen.getByText('브라우저 알림 꺼짐 ·')).toBeTruthy()
      expect(screen.queryByText(why)).toBeNull() // not a warning on every visit
      const how = screen.getByRole('button', { name: '켜는 방법' })
      fireEvent.click(how)
      expect(how.getAttribute('aria-expanded')).toBe('true')
      expect(screen.getByRole('note').textContent).toBe(why)
      cleanup()
    }
  })

  it('stays off when the browser refuses, and says where to allow it', async () => {
    vi.spyOn(platform, 'notifyPermission').mockReturnValue('default')
    vi.spyOn(platform, 'requestNotifyPermission').mockResolvedValue('denied')
    render(<OsNotifyToggle />)
    fireEvent.click(screen.getByRole('checkbox', { name: '브라우저 알림 받기' }))
    expect((await screen.findByRole('note')).textContent).toMatch(/알림이 차단되어 있습니다/)
    expect(screen.queryByRole('checkbox')).toBeNull()
  })
})
