import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from './api/http'
import type { ItemDto } from './api/types'
import { loadLabels, loadSystems, loadTargets, loadUsers, noteItems, resetLookups } from './lookups'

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

  it('item labels: only ids not known yet are fetched, 500 to a request, and an id with no live item is remembered', async () => {
    const get = vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
      const ids = new URL(path, 'http://x').searchParams.get('ids')!.split(',').map(Number)
      return ids.filter((id) => id !== 7).map((id) => ({ id, type: 'SCREEN', code: `C${id}`, name: null }))
    })
    const a = await loadLabels(1, [5, 7, 5])
    expect([...a.entries()]).toEqual([[5, { id: 5, type: 'SCREEN', code: 'C5', name: null }]])
    const b = await loadLabels(1, [5, 7, 8])
    expect([...b.keys()]).toEqual([5, 8])
    expect(get.mock.calls.map((c) => c[0])).toEqual(['/api/projects/1/items/refs?ids=5,7', '/api/projects/1/items/refs?ids=8'])
    get.mockClear()
    const many = Array.from({ length: 501 }, (_, i) => 100 + i)
    const [c, d] = await Promise.all([loadLabels(1, many), loadLabels(1, many)])
    expect(c.size).toBe(501)
    expect(d.size).toBe(501)
    expect(get.mock.calls.map((x) => (x[0] as string).split(',').length)).toEqual([500, 1])
  })

  it('a failed label fetch is not cached', async () => {
    const get = vi.spyOn(api, 'get').mockRejectedValueOnce(new Error('down'))
      .mockResolvedValue([{ id: 3, type: 'PROGRAM', code: 'P3', name: '프로그램' }])
    expect((await loadLabels(2, [3])).size).toBe(0)
    expect((await loadLabels(2, [3])).get(3)?.code).toBe('P3')
    expect(get).toHaveBeenCalledTimes(2)
  })

  it('item labels are asked again after a minute, an id with no live item too: a renamed or restored item shows its code', async () => {
    let now = 1_000_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    let codes: Record<number, string> = { 5: 'TMP-SCR-0001' }
    const get = vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
      const ids = new URL(path, 'http://x').searchParams.get('ids')!.split(',').map(Number)
      return ids.filter((id) => codes[id]).map((id) => ({ id, type: 'SCREEN', code: codes[id], name: null }))
    })
    expect([...(await loadLabels(3, [5, 7])).keys()]).toEqual([5])
    codes = { 5: 'SCR-0001', 7: 'SCR-0007' }
    now += 59_000
    expect((await loadLabels(3, [5, 7])).get(5)?.code).toBe('TMP-SCR-0001') // still fresh: no request
    expect(get).toHaveBeenCalledTimes(1)
    now += 2_000
    const later = await loadLabels(3, [5, 7])
    expect(later.get(5)?.code).toBe('SCR-0001')
    expect(later.get(7)?.code).toBe('SCR-0007')
    expect(get.mock.calls.map((c) => c[0])).toEqual(['/api/projects/3/items/refs?ids=5,7', '/api/projects/3/items/refs?ids=5,7'])
  })

  it('an item this client\'s store holds gives its cached label its code at once, with no request', async () => {
    const get = vi.spyOn(api, 'get').mockResolvedValue([{ id: 5, type: 'SCREEN', code: 'TMP-SCR-0001', name: '화면' }])
    const first = await loadLabels(4, [5])
    noteItems(4, new Map([[5, { id: 5, type: 'SCREEN', code: 'TMP-SCR-0001', name: '화면' } as ItemDto]]))
    expect((await loadLabels(4, [5])).get(5)).toBe(first.get(5)) // unchanged: the same label, so cells do not redraw
    noteItems(4, new Map([[5, { id: 5, type: 'SCREEN', code: 'SCR-0001', name: '화면' } as ItemDto], [9, { id: 9 } as ItemDto]]))
    expect((await loadLabels(4, [5])).get(5)).toEqual({ id: 5, type: 'SCREEN', code: 'SCR-0001', name: '화면' })
    expect(get).toHaveBeenCalledTimes(1)
    await loadLabels(4, [9]) // only labels already asked for are kept, not every item of the list
    expect(get).toHaveBeenCalledTimes(2)
  })

  it('link targets: one type\'s list is loaded once and shared', async () => {
    const get = vi.spyOn(api, 'get').mockResolvedValue({ items: [{ id: 1, code: 'P1' }], links: [], templateVersion: 1 })
    const [a, b] = await Promise.all([loadTargets(1, 'PROGRAM'), loadTargets(1, 'PROGRAM')])
    expect(a).toBe(b)
    expect(a[0].code).toBe('P1')
    await loadTargets(1, 'TABLE')
    expect(get.mock.calls.map((c) => c[0])).toEqual(['/api/projects/1/items?type=PROGRAM', '/api/projects/1/items?type=TABLE'])
  })
})
