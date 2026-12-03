import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, ApiError } from '../api/http'
import type { ItemDto, SessionUser } from '../api/types'
import { AuthProvider } from '../auth/AuthContext'
import { BizProvider } from '../biz/BizContext'
import { homeApi } from '../home/api'
import { resetLookups } from '../lookups'
import { resetMetaCache } from '../meta'
import type { ListSnapshot, ListStore } from '../sync/ListStore'
import { DetailPanel } from './DetailPanel'
import { TEST_META } from './testing'

const DELETED: ItemDto = {
  id: 5, type: 'SCREEN', code: 'SUPU2RT702', name: '통장 발급 이력 조회', bizId: 3, systemId: null, origin: 'CURRENT', ownerId: null, ownerIds: [], status: '작성중',
  parentId: null, sortKey: 'a', fields: {}, version: 2, createdBy: 8, updatedBy: 8, updatedAt: '2026-11-29T13:10:00Z',
}
const ME: SessionUser = { id: 8, login: 'ba1', displayName: '김민준', role: 'BA', roleLabel: 'BA', bizIds: [3], mustChangePassword: false, capabilities: [] }

/** A store of the one item, which the server sent as gone (ListStore: loaded, no item, its error). */
function goneStore(applied: unknown[]): ListStore {
  const snap = {
    byId: new Map(), links: [], templateVersion: 1, loaded: true, error: '삭제되었거나 없는 항목입니다.', pending: new Map(), rejected: new Map(),
    commentCounts: new Map(), attachmentCounts: new Map(), impactCounts: new Map(), analysis: new Map(),
  } as unknown as ListSnapshot
  return {
    type: 'SCREEN', itemId: 5, subscribe: () => () => {}, getSnapshot: () => snap, onSettled: () => () => {},
    applyBatch: (b: unknown) => {
      applied.push(b)
      return 'op'
    },
    watchComments: () => () => {}, watchAttachments: () => () => {}, watchFlow: () => () => {},
  } as unknown as ListStore
}

function setup(answer: () => Promise<ItemDto>) {
  vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
    if (path === '/api/auth/me') return structuredClone(ME)
    if (path === '/api/items/5') return answer()
    if (path === '/api/users') return [{ id: 8, login: 'ba1', displayName: '김민준' }]
    throw new Error(`not needed here: ${path}`)
  })
  vi.spyOn(homeApi, 'seen').mockResolvedValue({ pinned: false })
  const applied: unknown[] = []
  render(
    <MemoryRouter initialEntries={['/items/5']}>
      <AuthProvider>
        <BizProvider>
          <Routes>
            <Route path="/items/5" element={<DetailPanel store={goneStore(applied)} itemId={5} meta={TEST_META} projectId={1} mode="page" tab={null}
              onTab={() => {}} onOpen={() => {}} />} />
            <Route path="/lists/SCREEN" element={<p>화면 목록의 휴지통</p>} />
          </Routes>
        </BizProvider>
      </AuthProvider>
    </MemoryRouter>,
  )
  return applied
}

describe('an item that is not in its store', () => {
  beforeEach(() => {
    resetLookups()
    resetMetaCache()
  })
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('in the 휴지통: names it, says who moved it when, and offers 되살리기 and the list’s 휴지통 instead of tabs', async () => {
    const applied = setup(async () => DELETED)
    expect((await screen.findByRole('heading', { level: 2 })).textContent).toBe('SUPU2RT702통장 발급 이력 조회')
    expect((await screen.findByText(/휴지통에 있습니다/)).textContent).toBe('이 화면은 휴지통에 있습니다. 김민준님이 11-29 22:10에 옮겼습니다.')
    expect(screen.queryAllByRole('tab')).toHaveLength(0)

    fireEvent.click(screen.getByRole('button', { name: '되살리기' }))
    expect(applied).toEqual([{ restores: [5] }])
    fireEvent.click(screen.getByRole('link', { name: '화면 휴지통 보기' }))
    expect(await screen.findByText('화면 목록의 휴지통')).toBeTruthy()
  })

  it('gone for good: says so, with no way back to offer', async () => {
    setup(async () => {
      throw new ApiError(404, 'NOT_FOUND', '항목을 찾을 수 없습니다.')
    })
    expect((await screen.findByRole('alert')).textContent).toBe('없는 항목입니다. 주소가 잘렸거나 항목이 완전히 지워졌을 수 있습니다.')
    await waitFor(() => expect(screen.queryByRole('button', { name: '되살리기' })).toBeNull())
  })
})
