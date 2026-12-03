import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '../api/http'
import type { ItemDto, SessionUser } from '../api/types'
import { AuthProvider } from '../auth/AuthContext'
import { BizProvider } from '../biz/BizContext'
import { homeApi } from '../home/api'
import { resetLookups, type SystemRef } from '../lookups'
import { resetMetaCache } from '../meta'
import type { ListSnapshot, ListStore } from '../sync/ListStore'
import { DetailPanel } from './DetailPanel'
import { TEST_META } from './testing'

const ITEM: ItemDto = {
  id: 5, type: 'SCREEN', code: 'SCR-5', name: '주문 화면', bizId: 3, systemId: null, origin: 'CURRENT', ownerId: null, ownerIds: [], status: '작성중',
  parentId: null, sortKey: 'a', fields: {}, version: 1, createdBy: 1, updatedBy: 1, updatedAt: '2026-11-24T00:00:00Z',
}
const ME: SessionUser = { id: 8, login: 'ba1', displayName: '김민준', role: 'BA', roleLabel: 'BA', bizIds: [3], mustChangePassword: false, capabilities: [] }
const HINT = '이 항목이 지금 있는 현행 시스템입니다. 관리자가 정한 목록에서 고릅니다.'

function store(): ListStore {
  const snap = {
    byId: new Map([[5, ITEM]]), links: [], templateVersion: 1, loaded: true, error: null, pending: new Map(), rejected: new Map(),
    commentCounts: new Map(), attachmentCounts: new Map(), impactCounts: new Map(), analysis: new Map(),
  } as unknown as ListSnapshot
  return {
    type: 'SCREEN', subscribe: () => () => {}, getSnapshot: () => snap, applyBatch: () => 'op',
    watchComments: () => () => {}, watchAttachments: () => () => {}, watchFlow: () => () => {},
  } as unknown as ListStore
}

/** 정보 of one 화면, in a project with these 현행 시스템. */
async function info(systems: SystemRef[]): Promise<HTMLElement> {
  vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
    if (path === '/api/auth/me') return structuredClone(ME)
    if (path.startsWith('/api/projects/1/templates/SCREEN?')) return { type: 'SCREEN', version: 1, statuses: ['작성중'], fields: [] }
    if (path === '/api/projects/1/systems') return systems
    throw new Error(`not needed here: ${path}`)
  })
  vi.spyOn(homeApi, 'seen').mockResolvedValue({ pinned: false })
  render(
    <MemoryRouter>
      <AuthProvider>
        <BizProvider>
          <DetailPanel store={store()} itemId={5} meta={TEST_META} projectId={1} mode="drawer" tab="info" onTab={() => {}} onOpen={() => {}} />
        </BizProvider>
      </AuthProvider>
    </MemoryRouter>,
  )
  return screen.findByRole('form', { name: '정보' })
}

const labels = (form: HTMLElement) => [...form.querySelectorAll('.ilabel')].map((l) => l.textContent)

describe('정보 and 현행 시스템', () => {
  beforeEach(() => {
    resetLookups()
    resetMetaCache()
  })
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('leaves the field out with no 현행 시스템 or one', async () => {
    expect(labels(await info([]))).toEqual(['화면ID', '화면명', '업무', '구분', '담당자', '상태'])
    cleanup()
    resetLookups()
    expect(labels(await info([{ id: 2, name: 'WINGS+', sortKey: '1' }]))).not.toContain('현행 시스템')
  })

  it('shows it with two, its label saying what it is', async () => {
    const form = await info([{ id: 2, name: 'WINGS+', sortKey: '1' }, { id: 4, name: '신시스템', sortKey: '2' }])
    expect(labels(form)).toEqual(['화면ID', '화면명', '업무', '현행 시스템', '구분', '담당자', '상태'])
    expect(screen.getByText('현행 시스템', { selector: '.ilabel' }).getAttribute('title')).toBe(HINT)
  })
})
