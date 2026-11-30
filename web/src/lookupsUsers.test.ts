import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from './api/http'
import { forgetUsers, loadUsers, onUsersForgotten } from './lookups'

afterEach(() => {
  vi.restoreAllMocks()
  forgetUsers()
})

const person = (id: number, displayName: string) => ({ id, login: `u${id}`, displayName, department: '', active: true })

describe('the shared user list', () => {
  it('is read once until forgotten, then read again with whoever was added meanwhile', async () => {
    const get = vi.spyOn(api, 'get')
      .mockResolvedValueOnce([person(1, '관리자')])
      .mockResolvedValueOnce([person(1, '관리자'), person(502, '새 BA')])
    expect((await loadUsers()).map((u) => u.id)).toEqual([1])
    expect((await loadUsers()).map((u) => u.id)).toEqual([1])
    expect(get).toHaveBeenCalledTimes(1)

    const heard = vi.fn()
    const off = onUsersForgotten(heard)
    forgetUsers()
    off()
    expect(heard).toHaveBeenCalledTimes(1)
    expect((await loadUsers()).map((u) => u.id)).toEqual([1, 502])
    expect(get).toHaveBeenCalledTimes(2)
  })
})
