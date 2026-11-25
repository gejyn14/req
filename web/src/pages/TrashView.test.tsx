import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from '../api/http'
import type { ItemDto } from '../api/types'
import { testUser } from '../grid/testing'
import { listRights } from '../permissions'
import type { ListStore } from '../sync/ListStore'
import { TrashView } from './TrashView'

function deleted(id: number, over: Partial<ItemDto> = {}): ItemDto {
  return {
    id, type: 'SCREEN', code: `SCR-${id}`, name: `지운 화면 ${id}`, bizId: null, systemId: null, origin: 'CURRENT', ownerId: null,
    status: '작성중', parentId: null, fields: {}, version: 1, createdBy: 1, updatedAt: new Date(Date.UTC(2026, 10, 1) + id * 1000).toISOString(),
    ...over,
  } as unknown as ItemDto
}

describe('TrashView', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('draws only the rows in view of thousands of deleted items, the last deleted first', async () => {
    // jsdom has no layout: the trash box is 400px high.
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(function (this: Element) {
      return this.classList.contains('trash') ? 400 : 0
    })
    const items = Array.from({ length: 5000 }, (_, i) => deleted(i + 1))
    const get = vi.spyOn(api, 'get').mockResolvedValue({ items, links: [], templateVersion: 1 })
    const store = { project: 1, type: 'SCREEN', parent: null } as unknown as ListStore
    render(<TrashView store={store} label="화면" rights={listRights(testUser(7, 'ADMIN'), 'SCREEN')} />)
    const table = await screen.findByRole('table', { name: '휴지통' })
    expect(get).toHaveBeenCalledWith('/api/projects/1/items?type=SCREEN&deleted=true')
    const rows = [...table.querySelectorAll('tbody tr')].filter((r) => r.textContent)
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.length).toBeLessThan(100)
    expect(rows[0].textContent).toContain('SCR-5000')
    expect(screen.getByText('5,000건')).toBeTruthy()
  })

  it('복원 only on the rows the user may edit', async () => {
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(function (this: Element) {
      return this.classList.contains('trash') ? 400 : 0
    })
    vi.spyOn(api, 'get').mockResolvedValue({ items: [deleted(1, { bizId: 3 }), deleted(2, { bizId: 9 })], links: [], templateVersion: 1 })
    const store = { project: 1, type: 'SCREEN', parent: null } as unknown as ListStore
    const { unmount } = render(<TrashView store={store} label="화면" rights={listRights(testUser(7, 'DEV'), 'SCREEN')} />)
    const table = await screen.findByRole('table', { name: '휴지통' })
    const row = (code: string) => within(table).getByRole('cell', { name: code }).closest('tr') as HTMLElement
    expect(within(row('SCR-1')).getByRole('button', { name: '복원' })).toBeTruthy()
    expect(within(row('SCR-2')).queryByRole('button', { name: '복원' })).toBeNull()
    unmount()

    render(<TrashView store={store} label="화면" rights={listRights(testUser(7, 'VIEWER'), 'SCREEN')} />)
    expect(within(await screen.findByRole('table', { name: '휴지통' })).queryByRole('button', { name: '복원' })).toBeNull()
  })
})
