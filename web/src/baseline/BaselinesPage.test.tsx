import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '../api/http'
import type { SessionUser } from '../api/types'
import { AuthProvider } from '../auth/AuthContext'
import { BizProvider } from '../biz/BizContext'
import * as metaModule from '../meta'
import type { BaselineStage, BaselineView } from './api'
import { BaselinesPage } from './BaselinesPage'

const ADMIN: SessionUser = {
  id: 1, login: 'admin', displayName: '관리자', role: 'ADMIN', roleLabel: '관리자', bizIds: [], mustChangePassword: false,
  capabilities: ['USAGE', 'FEEDBACK', 'TAKE_BASELINE', 'DELETE_BASELINE', 'REGISTER_TEAM', 'STAFF_ACCOUNTS', 'PROJECT_SETTINGS'],
}
const BA: SessionUser = { ...ADMIN, id: 2, login: 'ba', displayName: 'BA', role: 'BA', roleLabel: 'BA', capabilities: [] }

const baseline = (id: number, name: string, stage: { id: number; name: string }): BaselineView => ({
  id, name, stage, createdBy: { id: 1, name: '관리자' }, createdAt: '2026-11-25T00:00:00Z', itemCount: 120, linkCount: 300, documentCount: 40,
})

let stages: BaselineStage[]
let baselines: BaselineView[]
let posted: { path: string; body: unknown }[]

function open(me: SessionUser) {
  vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
    if (path === '/api/auth/me') return structuredClone(me)
    if (path === '/api/projects') return [{ id: 7, code: 'P', name: '프로젝트' }]
    if (path === '/api/projects/7/biz') return []
    if (path === '/api/projects/7/baselines') return structuredClone(baselines)
    if (path === '/api/projects/7/baseline-stages') return structuredClone(stages)
    throw new Error(`unexpected GET ${path}`)
  })
  vi.spyOn(api, 'post').mockImplementation(async (path: string, body?: unknown) => {
    posted.push({ path, body })
    if (path === '/api/projects/7/baseline-stages') {
      const s = { id: 40, name: (body as { name: string }).name, position: stages.length + 1, baselines: 0 }
      stages = [...stages, s]
      return s
    }
    return {}
  })
  render(
    <MemoryRouter>
      <AuthProvider>
        <BizProvider>
          <BaselinesPage />
        </BizProvider>
      </AuthProvider>
    </MemoryRouter>,
  )
}

describe('BaselinesPage', () => {
  beforeEach(() => {
    vi.spyOn(metaModule, 'loadMeta').mockResolvedValue({ itemTypes: [{ code: 'SCREEN', label: '화면' }] } as unknown as metaModule.Meta)
    stages = [
      { id: 11, name: '현행 확정', position: 1, baselines: 1 }, { id: 12, name: '설계 확정', position: 2, baselines: 0 },
      { id: 13, name: '개발 착수', position: 3, baselines: 0 },
    ]
    baselines = [baseline(5, '현행 기준선', { id: 11, name: '현행 확정' })]
    posted = []
  })
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('takes a baseline at the 단계 picked, the first unless another is, and lists each one\'s 단계 and documents', async () => {
    open(ADMIN)
    const row = await screen.findByRole('row', { name: '현행 기준선' })
    expect(within(row).getAllByRole('cell').map((c) => c.textContent).slice(0, 2)).toEqual(['현행 기준선', '현행 확정'])
    expect(within(row).getByText('40')).toBeTruthy()

    const pick = await screen.findByRole('combobox', { name: '단계' })
    await waitFor(() => expect([...pick.querySelectorAll('option')].map((o) => o.textContent)).toEqual(['현행 확정', '설계 확정', '개발 착수']))
    expect(pick).toHaveProperty('value', '11')
    fireEvent.change(pick, { target: { value: '12' } })
    fireEvent.change(screen.getByRole('textbox', { name: '새 기준선 이름' }), { target: { value: '설계 기준선' } })
    fireEvent.click(screen.getByRole('button', { name: '기준선 만들기' }))
    await waitFor(() => expect(posted).toContainEqual({ path: '/api/projects/7/baselines', body: { name: '설계 기준선', stageId: 12 } }))
  })

  it('lets ADMIN add a 단계, and not delete one a baseline stands for', async () => {
    open(ADMIN)
    const list = await screen.findByRole('list', { name: '단계 목록' })
    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(3))
    const first = within(list).getAllByRole('listitem')[0]
    expect(within(first).getByRole('button', { name: '삭제' })).toHaveProperty('disabled', true)
    fireEvent.change(screen.getByRole('textbox', { name: '새 단계 이름' }), { target: { value: '통합 시험' } })
    fireEvent.click(screen.getByRole('button', { name: '단계 추가' }))
    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(4))
    expect(posted).toContainEqual({ path: '/api/projects/7/baseline-stages', body: { name: '통합 시험' } })
  })

  it('shows another role the 단계 and no way to take a baseline or change the 단계', async () => {
    open(BA)
    await screen.findByRole('row', { name: '현행 기준선' })
    expect(screen.queryByRole('combobox', { name: '단계' })).toBeNull()
    expect(screen.queryByRole('list', { name: '단계 목록' })).toBeNull()
  })
})
