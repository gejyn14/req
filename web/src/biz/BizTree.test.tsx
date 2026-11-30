import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '../api/http'
import type { SessionUser } from '../api/types'
import { AuthProvider } from '../auth/AuthContext'
import { BizProvider, useBiz, type BizItem } from './BizContext'
import { BizTreeFilter } from './BizTree'

const me = (capabilities: string[], bizIds: number[]): SessionUser =>
  ({ id: 1, login: 'ba', displayName: '분석', role: 'BA', roleLabel: 'BA', bizIds, mustChangePassword: false, capabilities }) as SessionUser

let biz: BizItem[]
let user: SessionUser

function Picked() {
  const { pick } = useBiz()
  return <output>{String(pick)}</output>
}

function mount() {
  render(
    <MemoryRouter><AuthProvider>
      <BizProvider own={user.bizIds} userId={user.id}>
        <BizTreeFilter />
        <Picked />
      </BizProvider>
    </AuthProvider></MemoryRouter>,
  )
}

describe('BizTreeFilter', () => {
  beforeEach(() => {
    localStorage.clear()
    biz = [
      { id: 3, code: 'MG', name: '증거금', active: true, parentId: null },
      { id: 5, code: 'MG-01', name: '통합증거금', active: true, parentId: 3 },
      { id: 4, code: 'FD', name: '자금', active: true, parentId: null },
    ]
    vi.spyOn(api, 'get').mockImplementation((async (path: string) => {
      if (path === '/api/auth/me') return structuredClone(user)
      if (path === '/api/projects') return [{ id: 1, code: 'P', name: '원장' }]
      if (path === '/api/projects/1/biz') return biz
      throw new Error(path)
    }) as typeof api.get)
  })
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it("starts at the user's 업무, and a name no 업무 has is added under the one chosen, then chosen", async () => {
    user = me(['ADD_BIZ'], [3, 5])
    const post = vi.spyOn(api, 'post').mockImplementation((async (_path: string, body: { name: string; parentId: number }) => {
      const made = { id: 9, code: 'MG-02', name: body.name, active: true, parentId: body.parentId }
      biz = [...biz, made]
      user = me(['ADD_BIZ'], [3, 5, 9])
      return made
    }) as typeof api.post)
    mount()
    const tree = await screen.findByRole('list', { name: '업무 목록' })
    await waitFor(() => expect(within(tree).getByRole('button', { name: '증거금' }).getAttribute('aria-current')).toBe('true'))

    fireEvent.change(screen.getByRole('searchbox', { name: '업무 찾기' }), { target: { value: '위탁증거금' } })
    fireEvent.click(screen.getByRole('button', { name: /'위탁증거금' 업무 추가/ }))
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('9'))
    expect(post).toHaveBeenCalledWith('/api/admin/projects/1/biz', { name: '위탁증거금', parentId: 3 })
    expect(within(tree).getByRole('button', { name: '위탁증거금' }).getAttribute('aria-current')).toBe('true')
  })

  it('offers no 업무 추가 to one who may not add 업무', async () => {
    user = me([], [3])
    mount()
    await screen.findByRole('button', { name: '증거금' })
    fireEvent.change(screen.getByRole('searchbox', { name: '업무 찾기' }), { target: { value: '새 업무' } })
    expect(screen.queryByRole('button', { name: /업무 추가/ })).toBeNull()
    expect(screen.queryByRole('button', { name: '증거금 아래에 업무 추가' })).toBeNull()
  })
})
