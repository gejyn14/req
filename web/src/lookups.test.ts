import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from './api/http'
import { loadSystems, loadUsers, resetLookups } from './lookups'

describe('lookups', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    resetLookups()
  })

  it('loads the users once, and each project\'s systems once', async () => {
    const get = vi.spyOn(api, 'get').mockImplementation(async (path: string) =>
      path === '/api/users'
        ? [{ id: 1, login: 'ba1', displayName: '김민준', department: '', active: true }]
        : [{ id: 5, name: 'WINGS', sortKey: 'a0' }])
    const [a, b] = await Promise.all([loadUsers(), loadUsers()])
    expect(a).toBe(b)
    expect(a[0].displayName).toBe('김민준')
    await loadSystems(1)
    await loadSystems(1)
    await loadSystems(2)
    expect(get.mock.calls.map((c) => c[0])).toEqual(['/api/users', '/api/projects/1/systems', '/api/projects/2/systems'])
  })

  it('a failed load is not cached', async () => {
    const get = vi.spyOn(api, 'get').mockRejectedValueOnce(new Error('down')).mockResolvedValue([])
    await expect(loadUsers()).rejects.toThrow('down')
    await expect(loadUsers()).resolves.toEqual([])
    expect(get).toHaveBeenCalledTimes(2)
  })
})
