import { cleanup, render, screen, within } from '@testing-library/react'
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

function open(user: object) {
  vi.spyOn(api, 'get').mockImplementation((async (path: string) => {
    if (path === '/api/auth/me') return user
    if (path === '/api/meta') return TEST_META
    if (path === '/api/projects') return [{ id: 1, code: 'P', name: '프로젝트' }]
    if (path === '/api/projects/1/biz') return [{ id: 3, code: 'B3', name: '업무 3', active: true }]
    if (path.startsWith('/api/projects/1/templates/')) {
      return {
        type: 'GOAL', version: 1, statuses: ['작성중', '완료'],
        fields: [{ key: 'screen_type', label: '화면유형', type: 'SELECT', options: { choices: ['조회'] }, required: true, bizId: null }],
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
  it('names each field by its label; a 관리자 finds its key on hover', async () => {
    open(me('ADMIN', ALL))
    const name = await screen.findByRole('textbox', { name: '화면유형 이름' })
    expect(name.getAttribute('title')).toBe('screen_type')
    expect(screen.queryByText('screen_type')).toBeNull()
  })

  it('shows a PM the common fields and statuses read-only, with no key', async () => {
    open(me('PM', ['USAGE', 'TAKE_BASELINE', 'REGISTER_TEAM']))
    const common = await screen.findByRole('table', { name: '공통 필드' })
    expect(await within(common).findByRole('cell', { name: '화면유형' })).toBeTruthy()
    expect(screen.queryByRole('textbox', { name: '화면유형 이름' })).toBeNull()
    expect(screen.queryByRole('button', { name: '필드 추가' })).toBeNull()
    expect(screen.queryByText('screen_type')).toBeNull()
    expect(document.querySelector('[title="screen_type"]')).toBeNull()
    expect(await screen.findByText('상태: 작성중 · 완료. 상태는 관리자가 정합니다.')).toBeTruthy()
  })
})
