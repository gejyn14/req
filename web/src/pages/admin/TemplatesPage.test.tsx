import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from '../../api/http'
import { AuthProvider } from '../../auth/AuthContext'
import { BizProvider } from '../../biz/BizContext'
import { resetMetaCache } from '../../meta'
import { TEST_META } from '../../panels/testing'
import { TemplatesPage } from './TemplatesPage'

const ALL = ['USAGE', 'FEEDBACK', 'TAKE_BASELINE', 'DELETE_BASELINE', 'REGISTER_TEAM', 'STAFF_ACCOUNTS', 'PROJECT_SETTINGS']
const me = (role: string, capabilities: string[]) =>
  ({ id: 1, login: 'u', displayName: '사용자', role, roleLabel: role, bizIds: [], mustChangePassword: false, capabilities })

function open(user: object, help?: string) {
  vi.spyOn(api, 'get').mockImplementation((async (path: string) => {
    if (path === '/api/auth/me') return user
    if (path === '/api/meta') return TEST_META
    if (path === '/api/projects') return [{ id: 1, code: 'P', name: '프로젝트' }]
    if (path === '/api/projects/1/biz') return [{ id: 3, code: 'B3', name: '업무 3', active: true }]
    if (path.startsWith('/api/projects/1/templates/')) {
      return {
        type: 'GOAL', version: 1, statuses: ['작성중', '완료'],
        fields: [{ key: 'screen_type', label: '화면유형', type: 'SELECT', options: { choices: ['조회'] }, required: true, bizId: null, help }],
      }
    }
    throw new Error(path)
  }) as typeof api.get)
  render(<MemoryRouter><AuthProvider><BizProvider><TemplatesPage /></BizProvider></AuthProvider></MemoryRouter>)
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  resetMetaCache()
})

describe('TemplatesPage', () => {
  it('an admin writes a field\'s 칸 설명 in its row and it is saved with the rest of the field', async () => {
    const patch = vi.spyOn(api, 'patch').mockResolvedValue({})
    open(me('ADMIN', ALL), '지금 설명')
    const box = await screen.findByRole('textbox', { name: '화면유형 설명' }) as HTMLInputElement
    expect(box.value).toBe('지금 설명')
    expect(box.maxLength).toBe(200)
    fireEvent.change(box, { target: { value: '  조회 또는 등록  ' } })
    fireEvent.blur(box)
    await waitFor(() => expect(patch).toHaveBeenCalledWith('/api/admin/projects/1/templates/GOAL/fields/screen_type',
      { label: '화면유형', required: true, options: { choices: ['조회'] }, help: '조회 또는 등록' }))
  })

  it('a PM reads the 칸 설명 with the common fields and cannot change it', async () => {
    open(me('PM', ['USAGE', 'TAKE_BASELINE', 'REGISTER_TEAM']), '조회 또는 등록')
    const common = await screen.findByRole('table', { name: '공통 칸' })
    expect(await within(common).findByRole('cell', { name: '조회 또는 등록' })).toBeTruthy()
    expect(screen.queryByRole('textbox', { name: '화면유형 설명' })).toBeNull()
  })

  it('names each field by its label; a 관리자 finds its key on hover', async () => {
    open(me('ADMIN', ALL))
    const name = await screen.findByRole('textbox', { name: '화면유형 이름' })
    expect(name.getAttribute('title')).toBe('screen_type')
    expect(screen.queryByText('screen_type')).toBeNull()
  })

  it('shows a PM the common fields and statuses read-only, with no key', async () => {
    open(me('PM', ['USAGE', 'TAKE_BASELINE', 'REGISTER_TEAM']))
    const common = await screen.findByRole('table', { name: '공통 칸' })
    expect(await within(common).findByRole('cell', { name: '화면유형' })).toBeTruthy()
    expect(screen.queryByRole('textbox', { name: '화면유형 이름' })).toBeNull()
    expect(screen.queryByRole('button', { name: '칸 추가' })).toBeNull()
    expect(screen.queryByText('screen_type')).toBeNull()
    expect(document.querySelector('[title="screen_type"]')).toBeNull()
    expect(await screen.findByText('상태: 작성중 · 완료. 상태는 관리자가 정합니다.')).toBeTruthy()
  })
})
