import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from '../../api/http'
import { AuthProvider } from '../../auth/AuthContext'
import { BizProvider, type BizItem } from '../../biz/BizContext'
import { ProjectPage } from './ProjectPage'

const me = (role: string, capabilities: string[], bizIds: number[]) =>
  ({ id: 1, login: 'u', displayName: '사용자', role, roleLabel: role, bizIds, mustChangePassword: false, capabilities })

const OWN: BizItem = { id: 3, code: 'B3', name: '내 업무', active: true }
const OTHER: BizItem = { id: 9, code: 'B9', name: '남의 업무', active: true }

function open(user: () => object, biz: () => BizItem[]) {
  const get = vi.spyOn(api, 'get').mockImplementation((async (path: string) => {
    if (path === '/api/auth/me') return user()
    if (path === '/api/projects') return [{ id: 1, code: 'P', name: '프로젝트' }]
    if (path === '/api/projects/1/biz') return biz().filter((b) => b.active)
    if (path === '/api/admin/projects/1/biz') return biz()
    if (path === '/api/admin/projects/1/systems') return [{ id: 5, name: '원장' }]
    if (path === '/api/admin/users') {
      return [{ id: 2, login: 'ba2', displayName: '둘', department: '', role: 'BA', roleLabel: 'BA', active: true, mustChangePassword: false, locked: false }]
    }
    if (path === '/api/admin/projects/1/user-biz') return { 2: [3] }
    throw new Error(path)
  }) as typeof api.get)
  render(<MemoryRouter><AuthProvider><BizProvider><ProjectPage /></BizProvider></AuthProvider></MemoryRouter>)
  return get
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('ProjectPage', () => {
  it('shows a BA the 업무 alone: 업무 추가, and a name box only on the 업무 they are in', async () => {
    const get = open(() => me('BA', ['ADD_BIZ'], [3]), () => [OWN, OTHER])
    const table = await screen.findByRole('table', { name: '업무' })
    expect(await within(table).findByRole('textbox', { name: 'B3 이름' })).toBeTruthy()
    expect(within(table).queryByRole('textbox', { name: 'B9 이름' })).toBeNull()
    expect(within(table).getByRole('cell', { name: '남의 업무' })).toBeTruthy()
    expect((within(table).getByRole('checkbox', { name: 'B3 사용' }) as HTMLInputElement).disabled).toBe(true)
    expect(screen.getByRole('button', { name: '업무 추가' })).toBeTruthy()
    for (const heading of ['현행 시스템', '사용자별 업무', '쓰는 목록', '다시 알림']) expect(screen.queryByRole('heading', { name: heading })).toBeNull()
    expect(screen.queryByRole('table', { name: '사용자별 업무' })).toBeNull()
    const asked = get.mock.calls.map(([path]) => path)
    expect(asked).not.toContain('/api/admin/users')
    expect(asked).not.toContain('/api/admin/projects/1/systems')
  })

  it('after a BA adds a 업무, reads the session again so the new 업무 is theirs at once', async () => {
    let mine = [3]
    let biz = [OWN]
    const get = open(() => me('BA', ['ADD_BIZ'], mine), () => biz)
    const post = vi.spyOn(api, 'post').mockImplementation((async () => {
      mine = [3, 4]
      biz = [OWN, { id: 4, code: 'B4', name: '새 업무', active: true }]
      return biz[1]
    }) as typeof api.post)
    await screen.findByRole('textbox', { name: 'B3 이름' })
    fireEvent.change(screen.getByLabelText('코드'), { target: { value: 'B4' } })
    fireEvent.change(screen.getByLabelText('이름'), { target: { value: '새 업무' } })
    fireEvent.click(screen.getByRole('button', { name: '업무 추가' }))
    expect(await screen.findByRole('textbox', { name: 'B4 이름' })).toBeTruthy()
    expect(post).toHaveBeenCalledWith('/api/admin/projects/1/biz', { code: 'B4', name: '새 업무' })
    await waitFor(() => expect(get.mock.calls.filter(([path]) => path === '/api/auth/me')).toHaveLength(2))
  })

  it('shows a PM what it showed before: any 업무\'s name, 현행 시스템 and 사용자별 업무', async () => {
    const get = open(() => me('PM', ['USAGE', 'TAKE_BASELINE', 'ADD_BIZ', 'REGISTER_TEAM'], []), () => [OWN, OTHER])
    expect(await screen.findByRole('textbox', { name: 'B9 이름' })).toBeTruthy()
    expect(await screen.findByRole('table', { name: '사용자별 업무' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: '현행 시스템' })).toBeTruthy()
    expect(screen.getByText('현행 시스템은 관리자가 정합니다.')).toBeTruthy()
    vi.spyOn(api, 'post').mockResolvedValue(OTHER)
    fireEvent.change(screen.getByLabelText('코드'), { target: { value: 'B5' } })
    fireEvent.change(screen.getByLabelText('이름'), { target: { value: '팀' } })
    fireEvent.click(screen.getByRole('button', { name: '업무 추가' }))
    await waitFor(() => expect(get.mock.calls.filter(([path]) => path === '/api/admin/users').length).toBeGreaterThan(1))
    expect(get.mock.calls.filter(([path]) => path === '/api/auth/me')).toHaveLength(1)
  })
})
