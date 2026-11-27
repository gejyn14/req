import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, ApiError } from '../../api/http'
import type { AdminUser } from '../../api/types'
import { AuthProvider } from '../../auth/AuthContext'
import { BizProvider } from '../../biz/BizContext'
import { platform } from '../../platform'
import { ProjectPage } from './ProjectPage'
import { UsersPage } from './UsersPage'

const user = (id: number, login: string, displayName: string, department = '', role: AdminUser['role'] = 'BA'): AdminUser =>
  ({ id, login, displayName, department, role, roleLabel: role, active: true, mustChangePassword: false, locked: false })

const USERS = [user(1, 'admin', '관리자', '', 'ADMIN'), user(2, 'park', '박하나', '수신팀'), user(3, 'choi', '최둘', '여신팀')]
const BIZ = [{ id: 3, code: 'SU', name: '수신 업무', active: true }, { id: 4, code: 'YE', name: '여신 업무', active: true }]

function answer(users: AdminUser[] = USERS) {
  return vi.spyOn(api, 'get').mockImplementation((async (path: string) => {
    if (path === '/api/auth/me') return { id: 1, login: 'admin', displayName: '관리자', role: 'ADMIN', roleLabel: '관리자', bizIds: [], mustChangePassword: false }
    if (path === '/api/projects') return [{ id: 1, code: 'P', name: '프로젝트' }]
    if (path === '/api/projects/1/biz' || path === '/api/admin/projects/1/biz') return BIZ
    if (path === '/api/admin/projects/1/systems') return []
    if (path === '/api/admin/projects/1/user-biz') return { 2: [3] }
    if (path === '/api/admin/users') return users
    throw new Error(path)
  }) as typeof api.get)
}

function show(page: React.ReactNode) {
  render(<MemoryRouter><AuthProvider><BizProvider>{page}</BizProvider></AuthProvider></MemoryRouter>)
}

beforeEach(() => {
  answer()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('UsersPage', () => {
  it('사용자 추가 takes a 업무, and the accounts made here stay listed with their 임시 비밀번호 to copy', async () => {
    const post = vi.spyOn(api, 'post')
      .mockResolvedValueOnce({ ...user(50, 'kim', '김셋'), tempPassword: 'T-1' })
      .mockResolvedValueOnce({ ...user(51, 'lee', '이넷'), tempPassword: 'T-2' })
    const put = vi.spyOn(api, 'put').mockResolvedValue({})
    const write = vi.spyOn(platform, 'writeClipboardText').mockResolvedValue()
    show(<UsersPage />)
    await screen.findByText('park')
    const form = screen.getByRole('form', { name: '사용자 추가' })
    await waitFor(() => expect(within(form).getAllByRole('option', { name: '수신 업무' })).toHaveLength(1))
    fireEvent.change(within(form).getByRole('textbox', { name: '아이디' }), { target: { value: 'kim' } })
    fireEvent.change(within(form).getByRole('textbox', { name: '이름' }), { target: { value: '김셋' } })
    fireEvent.change(within(form).getByRole('combobox', { name: '업무' }), { target: { value: '3' } })
    fireEvent.click(within(form).getByRole('button', { name: '사용자 추가' }))
    await waitFor(() => expect(put).toHaveBeenCalledWith('/api/admin/users/50/biz', { bizIds: [3] }))
    expect(post).toHaveBeenCalledWith('/api/admin/users', { login: 'kim', displayName: '김셋', department: '', role: 'BA' })

    fireEvent.change(within(form).getByRole('textbox', { name: '아이디' }), { target: { value: 'lee' } })
    fireEvent.click(within(form).getByRole('button', { name: '사용자 추가' }))
    const made = await screen.findByRole('table', { name: '이번에 만든 계정' })
    await waitFor(() => expect(within(made).getAllByRole('row')).toHaveLength(3))
    expect(put).toHaveBeenLastCalledWith('/api/admin/users/51/biz', { bizIds: [3] }) // the 업무 and 역할 stay for the next one of the team
    expect(within(made).getAllByRole('row').map((r) => r.textContent)).toEqual(['아이디이름업무임시 비밀번호', 'kim김셋수신 업무T-1', 'lee이넷수신 업무T-2'])

    fireEvent.click(screen.getByRole('button', { name: '계정과 임시 비밀번호 복사' }))
    await waitFor(() => expect(write).toHaveBeenCalledWith('아이디\t이름\t업무\t임시 비밀번호\r\nkim\t김셋\t수신 업무\tT-1\r\nlee\t이넷\t수신 업무\tT-2'))
  })

  it('an account whose 업무 could not be given is listed without it, with its 임시 비밀번호, and says why', async () => {
    vi.spyOn(api, 'post').mockResolvedValueOnce({ ...user(52, 'jung', '정다섯'), tempPassword: 'T-3' })
    vi.spyOn(api, 'put').mockRejectedValueOnce(new ApiError(409, 'CONFLICT', '업무를 정하지 못했습니다.'))
    show(<UsersPage />)
    await screen.findByText('park')
    const form = screen.getByRole('form', { name: '사용자 추가' })
    await waitFor(() => expect(within(form).getAllByRole('option', { name: '수신 업무' })).toHaveLength(1))
    fireEvent.change(within(form).getByRole('textbox', { name: '아이디' }), { target: { value: 'jung' } })
    fireEvent.change(within(form).getByRole('textbox', { name: '이름' }), { target: { value: '정다섯' } })
    fireEvent.change(within(form).getByRole('combobox', { name: '업무' }), { target: { value: '3' } })
    fireEvent.click(within(form).getByRole('button', { name: '사용자 추가' }))
    const made = await screen.findByRole('table', { name: '이번에 만든 계정' })
    await waitFor(() => expect(within(made).getAllByRole('row').map((r) => r.textContent)).toEqual(['아이디이름업무임시 비밀번호', 'jung정다섯T-3']))
    expect((await screen.findByRole('alert')).textContent).toBe('업무를 정하지 못했습니다.')
  })

  it('찾기 narrows the users by 아이디, 이름 or 부서, under a header that stays', async () => {
    show(<UsersPage />)
    const table = await screen.findByRole('table', { name: '사용자' })
    await within(table).findByText('park')
    expect(table.closest('.tablebox')).not.toBeNull()
    fireEvent.change(screen.getByRole('searchbox', { name: '사용자 찾기' }), { target: { value: '여신' } })
    expect(within(table).getAllByRole('row').slice(1).map((r) => r.querySelector('.mono')?.textContent)).toEqual(['choi'])
    expect(screen.getByText('3명 중 1명')).toBeTruthy()
  })

  it('a role change asks first, and 취소 leaves it', async () => {
    const patch = vi.spyOn(api, 'patch').mockResolvedValue(user(2, 'park', '박하나', '수신팀', 'DEV'))
    show(<UsersPage />)
    const role = (await screen.findByRole('combobox', { name: 'park 역할' })) as HTMLSelectElement
    fireEvent.change(role, { target: { value: 'DEV' } })
    const ask = screen.getByRole('dialog', { name: 'park의 역할을 바꿀까요?' })
    expect(ask.textContent).toContain('BA에서 설계/개발로 바꿉니다.')
    expect(patch).not.toHaveBeenCalled()
    fireEvent.click(within(ask).getByRole('button', { name: '취소' }))
    expect(role.value).toBe('BA')
    expect(patch).not.toHaveBeenCalled()

    fireEvent.change(role, { target: { value: 'DEV' } })
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '바꾸기' }))
    await waitFor(() => expect(patch).toHaveBeenCalledWith('/api/admin/users/2', { role: 'DEV' }))
  })
})

describe('ProjectPage 사용자별 업무', () => {
  it('찾기 narrows the users, under a header that stays', async () => {
    show(<ProjectPage />)
    const table = await screen.findByRole('table', { name: '사용자별 업무' })
    await within(table).findByText('park')
    expect(table.closest('.tablebox')).not.toBeNull()
    fireEvent.change(screen.getByRole('searchbox', { name: '사용자별 업무에서 찾기' }), { target: { value: 'par' } })
    expect(within(table).getAllByRole('row').slice(1).map((r) => r.querySelector('.mono')?.textContent)).toEqual(['park'])
  })
})
