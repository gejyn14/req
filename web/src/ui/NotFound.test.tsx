import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api, ApiError } from '../api/http'
import type { SessionUser } from '../api/types'
import { AuthProvider } from '../auth/AuthContext'
import { BizProvider } from '../biz/BizContext'
import { resetMetaCache } from '../meta'
import { ItemPage } from '../pages/ItemPage'
import { TEST_META } from '../panels/testing'

const ME: SessionUser = { id: 8, login: 'ba1', displayName: '김민준', role: 'BA', roleLabel: 'BA', bizIds: [3], mustChangePassword: false, capabilities: [] }

function mount(at: string) {
  vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
    if (path === '/api/auth/me') return structuredClone(ME)
    if (path === '/api/meta') return TEST_META
    if (path === '/api/projects') return [{ id: 1, code: 'P', name: '원장' }]
    if (path === '/api/projects/1/biz') return []
    throw new ApiError(404, 'NOT_FOUND', '항목을 찾을 수 없습니다.')
  })
  render(
    <MemoryRouter initialEntries={[at]}>
      <AuthProvider>
        <BizProvider>
          <Routes>
            <Route path="/items/:id" element={<ItemPage />} />
          </Routes>
        </BizProvider>
      </AuthProvider>
    </MemoryRouter>,
  )
}

describe('없는 화면', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    resetMetaCache()
  })

  it('an item that never existed (or is gone for good) says so, with the address, a search and 내 할 일', async () => {
    mount('/items/99999')
    expect(await screen.findByRole('heading', { level: 2, name: '이 주소에는 화면이 없습니다' })).toBeTruthy()
    expect(screen.getByText('/items/99999')).toBeTruthy()
    expect(screen.getByRole('combobox', { name: '코드나 이름으로 찾기' })).toBeTruthy()
    expect(screen.getByRole('link', { name: '내 할 일로' }).getAttribute('href')).toBe('/')
    expect(document.title).toBe('없는 화면 · 요구사항 관리')
  })

  it('an address that is no id says the same', async () => {
    mount('/items/abc')
    expect(await screen.findByRole('heading', { level: 2, name: '이 주소에는 화면이 없습니다' })).toBeTruthy()
  })
})
