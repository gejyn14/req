import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from '../api/http'
import type { ItemDto } from '../api/types'
import type { ListStore } from '../sync/ListStore'
import { TrashView } from './TrashView'

function deleted(id: number): ItemDto {
  return {
    id, type: 'SCREEN', code: `SCR-${id}`, name: `지운 화면 ${id}`, bizId: null, systemId: null, origin: 'CURRENT', ownerId: null,
    status: '작성중', parentId: null, fields: {}, version: 1, updatedAt: new Date(Date.UTC(2026, 10, 1) + id * 1000).toISOString(),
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
    render(<TrashView store={store} label="화면" />)
    const table = await screen.findByRole('table', { name: '휴지통' })
    expect(get).toHaveBeenCalledWith('/api/projects/1/items?type=SCREEN&deleted=true')
    const rows = [...table.querySelectorAll('tbody tr')].filter((r) => r.textContent)
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.length).toBeLessThan(100)
    expect(rows[0].textContent).toContain('SCR-5000')
    expect(screen.getByText('5,000건')).toBeTruthy()
  })
})
