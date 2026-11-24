import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { usePresence, type PresenceSocket } from './presence'
import type { ClientMsg, ListKeyMsg, ServerMsg } from './SyncSocket'

const KEY: ListKeyMsg = { project: 1, type: 'SCREEN', parent: null }

class Socket implements PresenceSocket {
  sent: ClientMsg[] = []
  private hs = new Set<(m: Extract<ServerMsg, { t: 'presence' }>) => void>()
  send(m: ClientMsg): boolean {
    this.sent.push(m)
    return true
  }
  on(_t: 'presence', h: (m: Extract<ServerMsg, { t: 'presence' }>) => void): () => void {
    this.hs.add(h)
    return () => this.hs.delete(h)
  }
  emit(m: Extract<ServerMsg, { t: 'presence' }>) {
    this.hs.forEach((h) => h(m))
  }
  focuses() {
    return this.sent.filter((m) => m.t === 'focus').map((m) => (m.t === 'focus' ? [m.item, m.field] : null))
  }
}

describe('usePresence', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('says it is in the list, then sends the cell once per change, at most one focus per 100ms, the latest last', () => {
    const socket = new Socket()
    const { result } = renderHook(() => usePresence(socket, KEY, true))
    expect(socket.sent).toEqual([{ t: 'focus', ...KEY, item: null, field: null }]) // viewing, on no cell yet
    act(() => vi.advanceTimersByTime(100))
    act(() => result.current.focus({ id: 5, key: 'name' }))
    expect(socket.sent.at(-1)).toEqual({ t: 'focus', ...KEY, item: 5, field: 'name' })
    act(() => result.current.focus({ id: 5, key: 'name' })) // the same cell: nothing
    act(() => result.current.focus({ id: 5, key: 'biz' }))
    act(() => result.current.focus({ id: 6, key: 'biz' }))
    expect(socket.focuses()).toEqual([[null, null], [5, 'name']])
    act(() => vi.advanceTimersByTime(100))
    expect(socket.focuses()).toEqual([[null, null], [5, 'name'], [6, 'biz']])
    act(() => vi.advanceTimersByTime(500))
    expect(socket.focuses()).toHaveLength(3)
    act(() => result.current.focus(null)) // blur
    expect(socket.focuses().at(-1)).toEqual([null, null])
    expect(socket.focuses()).toHaveLength(4)
  })

  it('waits for the list to be live, and sends again after a reconnect', () => {
    const socket = new Socket()
    const { result, rerender } = renderHook(({ live }) => usePresence(socket, KEY, live), { initialProps: { live: false } })
    act(() => result.current.focus({ id: 5, key: 'name' }))
    expect(socket.sent).toEqual([])
    rerender({ live: true })
    expect(socket.focuses()).toEqual([[5, 'name']])
    rerender({ live: false })
    act(() => vi.advanceTimersByTime(200))
    rerender({ live: true })
    expect(socket.focuses()).toEqual([[5, 'name'], [5, 'name']])
  })

  it('shows the users of its own list only', () => {
    const socket = new Socket()
    const { result } = renderHook(() => usePresence(socket, KEY, true))
    const u = { id: 3, name: '김민준', color: '#d9480f', item: 5, field: 'name' }
    act(() => socket.emit({ t: 'presence', ...KEY, type: 'PROGRAM', users: [u] }))
    expect(result.current.users).toEqual([])
    act(() => socket.emit({ t: 'presence', ...KEY, users: [u] }))
    expect(result.current.users).toEqual([u])
  })
})
