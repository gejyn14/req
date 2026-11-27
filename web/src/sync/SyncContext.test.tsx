import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { platform } from '../platform'
import { NotifyProvider, ReloadBar, useNotify, type Notify } from './SyncContext'
import type { SocketStatus } from './SyncSocket'

describe('notify', () => {
  afterEach(() => vi.useRealTimers())

  it('shows a short toast that goes away by itself', () => {
    vi.useFakeTimers()
    let notify: (text: string) => void = () => {}
    function Probe() {
      notify = useNotify()
      return null
    }
    render(<NotifyProvider><Probe /></NotifyProvider>)
    act(() => notify('다른 사람이 바꾼 2칸은 되돌리지 않았습니다'))
    expect(screen.getByRole('status').textContent).toBe('다른 사람이 바꾼 2칸은 되돌리지 않았습니다')
    act(() => vi.advanceTimersByTime(5000))
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('a toast with a button stays 10 seconds, and while its button has the focus; the button runs once and the toast goes', () => {
    vi.useFakeTimers()
    let notify: Notify = () => {}
    function Probe() {
      notify = useNotify()
      return null
    }
    const run = vi.fn()
    render(<NotifyProvider><Probe /></NotifyProvider>)
    act(() => notify('연결 삭제 1: REQ-H-00947', { label: '되돌리기', run }))
    act(() => vi.advanceTimersByTime(5000))
    expect(screen.getByRole('status').textContent).toBe('연결 삭제 1: REQ-H-00947되돌리기')
    screen.getByRole('button', { name: '되돌리기' }).focus()
    act(() => vi.advanceTimersByTime(8000))
    expect(screen.getByRole('status')).toBeTruthy() // the focus is on its button
    fireEvent.click(screen.getByRole('button', { name: '되돌리기' }))
    expect(run).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('status')).toBeNull()
  })
})

/** The status side of a SyncSocket: a newer build is out and one edit is still unsaved. */
class FakeStatus {
  status: SocketStatus = { state: 'open', reloadAvailable: true, unsaved: 1 }
  private subs = new Set<() => void>()
  private waiters: (() => void)[] = []
  getStatus = () => this.status
  subscribeStatus = (cb: () => void) => {
    this.subs.add(cb)
    return () => void this.subs.delete(cb)
  }
  whenSaved = () => (this.status.unsaved === 0 ? Promise.resolve() : new Promise<void>((r) => this.waiters.push(r)))
  saveAll() {
    this.status = { ...this.status, unsaved: 0 }
    this.subs.forEach((cb) => cb())
    this.waiters.splice(0).forEach((r) => r())
  }
}

describe('ReloadBar', () => {
  afterEach(() => vi.restoreAllMocks())

  it('새로고침 waits until every edit is saved, showing 저장 중… meanwhile', async () => {
    const reload = vi.spyOn(platform, 'reload').mockImplementation(() => {})
    const s = new FakeStatus()
    render(<ReloadBar socket={s} />)
    fireEvent.click(screen.getByRole('button', { name: '새로고침' }))
    expect(screen.getByRole('status').textContent).toContain('저장 중…')
    expect(reload).not.toHaveBeenCalled()
    await act(async () => s.saveAll())
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('reloads at once when nothing is waiting', async () => {
    const reload = vi.spyOn(platform, 'reload').mockImplementation(() => {})
    const s = new FakeStatus()
    s.saveAll()
    render(<ReloadBar socket={s} />)
    await act(async () => fireEvent.click(screen.getByRole('button', { name: '새로고침' })))
    expect(reload).toHaveBeenCalledTimes(1)
  })
})
