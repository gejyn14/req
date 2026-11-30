import { cleanup, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, expect, test, vi } from 'vitest'
import { api } from '../api/http'
import { AuthProvider } from '../auth/AuthContext'
import { BizProvider } from '../biz/BizContext'
import { AccountPage } from './AccountPage'

const ME = {
  id: 5, login: 'park', displayName: '박하나', department: '수신팀', role: 'BA', roleLabel: 'BA', bizIds: [3, 4], mustChangePassword: false,
  capabilities: [],
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

test('내 계정 has its title, then 내 정보, 비밀번호 변경 and AI 연결 in one column', async () => {
  vi.spyOn(api, 'get').mockImplementation((async (path: string) => {
    if (path === '/api/auth/me') return ME
    if (path === '/api/projects') return [{ id: 1, code: 'P', name: '프로젝트' }]
    if (path === '/api/projects/1/biz') return [{ id: 3, code: 'SU', name: '수신 업무', active: true }, { id: 4, code: 'YE', name: '여신 업무', active: true }]
    if (path === '/api/mcp/tokens') return { enabled: true, tokens: [] }
    throw new Error(path)
  }) as typeof api.get)
  render(<MemoryRouter><AuthProvider><BizProvider own={ME.bizIds}><AccountPage /></BizProvider></AuthProvider></MemoryRouter>)

  const info = await screen.findByRole('region', { name: '내 정보' })
  await within(info).findByText('수신 업무, 여신 업무')
  const page = screen.getByRole('region', { name: '내 계정' })
  expect(within(page).getByRole('heading', { level: 2 }).textContent).toBe('내 계정')
  const pairs = [...info.querySelectorAll('dt')].map((dt) => `${dt.textContent}=${dt.nextElementSibling?.textContent}`)
  expect(pairs).toEqual(['아이디=park', '이름=박하나', '부서=수신팀', '역할=BA', '담당 업무=수신 업무, 여신 업무'])
  expect(within(info).queryByRole('textbox'), 'read-only').toBeNull()

  const cards = [...page.querySelectorAll(':scope > .card')].map((c) => c.querySelector('h3')?.textContent)
  expect(cards).toEqual(['내 정보', '비밀번호 변경', 'AI 연결 (MCP)'])
})
