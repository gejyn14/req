import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api, ApiError, setRedirect, setSignInAgain } from '../api/http'
import type { SessionUser } from '../api/types'
import { AppShell } from '../pages/AppShell'
import { LoginPage } from '../pages/LoginPage'
import { SignupPage } from '../pages/SignupPage'
import { AuthProvider } from './AuthContext'

const BIZ: SessionUser = { id: 7, login: 'biz1', displayName: '최현업', role: 'BUSINESS', roleLabel: '현업', bizIds: [], mustChangePassword: false, capabilities: [] }

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const ended = () => json(401, { code: 'UNAUTHENTICATED', message: '로그인이 필요합니다.' })

/** The server: answers by method and path, in the order given for each; the last answer repeats. */
function server(routes: Record<string, Response[]>) {
  const calls: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (path: string, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${path}`
    calls.push(key)
    const list = routes[key]
    if (!list) throw new Error(`not needed here: ${key}`)
    return (list.length > 1 ? list.shift()! : list[0]).clone()
  }))
  return calls
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  setRedirect((p) => window.location.assign(p))
  setSignInAgain(async () => false)
})

function Where() {
  const l = useLocation()
  return <p data-testid="at">{l.pathname + l.search}</p>
}

/** A page that holds typed text and saves it: what a session ending must not throw away. */
function Writing() {
  const [text, setText] = useState('')
  const [said, setSaid] = useState('')
  return (
    <div>
      <textarea aria-label="본문" value={text} onChange={(e) => setText(e.target.value)} />
      <button type="button" onClick={() => api.put('/api/x', { text }).then(() => setSaid('저장됨'), (e: ApiError) => setSaid(e.message))}>저장</button>
      <p data-testid="said">{said}</p>
    </div>
  )
}

function mount(at: string) {
  render(
    <MemoryRouter initialEntries={[at]}>
      <AuthProvider>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/signup" element={<SignupPage />} />
          <Route element={<AppShell />}>
            <Route path="/lists/:type" element={<p>목록</p>} />
          </Route>
          <Route path="/items/:id" element={<p>항목</p>} />
          <Route path="/write" element={<Writing />} />
          <Route path="/" element={<p>내 할 일</p>} />
        </Routes>
        <Where />
      </AuthProvider>
    </MemoryRouter>,
  )
}

const signIn = () => {
  fireEvent.change(screen.getByLabelText('아이디'), { target: { value: 'biz1' } })
  fireEvent.change(screen.getByLabelText('비밀번호'), { target: { value: 'pw' } })
  fireEvent.click(screen.getByRole('button', { name: '로그인' }))
}

describe('회원 가입', () => {
  it('stays open with no session: it is for those with no account', async () => {
    const calls = server({ 'GET /api/auth/me': [ended()] })
    mount('/signup')
    await waitFor(() => expect(calls).toContain('GET /api/auth/me'))
    await act(async () => {})
    expect(screen.getByTestId('at').textContent).toBe('/signup')
    expect(screen.getByRole('heading', { name: '회원 가입' })).toBeTruthy()
  })

  it('a login whose request waits says so and stays on the login page', async () => {
    server({ 'GET /api/auth/me': [ended()], 'POST /api/auth/login': [json(403, { code: 'SIGNUP_PENDING', message: '가입 승인을 기다리고 있습니다.' })] })
    mount('/login')
    signIn()
    expect((await screen.findByRole('alert')).textContent).toBe('가입 승인을 기다리고 있습니다.')
    expect(screen.getByTestId('at').textContent).toBe('/login')
  })
})

describe('a link opened with no session', () => {
  it('goes to the login page with the address, which says it will come back', async () => {
    server({ 'GET /api/auth/me': [ended()] })
    mount('/lists/SCREEN?mine=1')
    await waitFor(() => expect(screen.getByTestId('at').textContent).toBe('/login?next=%2Flists%2FSCREEN%3Fmine%3D1'))
    expect(screen.getByText('로그인하면 보던 화면으로 돌아갑니다.')).toBeTruthy()
  })

  it('comes back to that address after login, not to 내 할 일', async () => {
    server({ 'GET /api/auth/me': [ended()], 'POST /api/auth/login': [json(200, { user: BIZ })] })
    mount('/login?next=%2Fitems%2F20%3Ftab%3Dlinks')
    signIn()
    await waitFor(() => expect(screen.getByTestId('at').textContent).toBe('/items/20?tab=links'))
  })

  it('goes to 내 할 일 when next names another site', async () => {
    server({ 'GET /api/auth/me': [ended()], 'POST /api/auth/login': [json(200, { user: BIZ })] })
    mount('/login?next=%2F%2Fevil.example%2Fx')
    expect(screen.queryByText('로그인하면 보던 화면으로 돌아갑니다.')).toBeNull()
    signIn()
    await waitFor(() => expect(screen.getByTestId('at').textContent).toBe('/'))
  })
})

describe('a session that ends while someone writes', () => {
  it('asks to log in again over the page, keeps the text, and saves it after', async () => {
    const calls = server({
      'GET /api/auth/me': [json(200, BIZ)],
      'PUT /api/x': [ended(), json(200, {})],
      'POST /api/auth/login': [json(200, { user: BIZ })],
    })
    mount('/write')
    await waitFor(() => expect(calls).toContain('GET /api/auth/me'))
    fireEvent.change(screen.getByLabelText('본문'), { target: { value: '회의 다녀와서 이어 쓴 두 번째 문단' } })
    fireEvent.click(screen.getByRole('button', { name: '저장' }))

    await screen.findByText('오래 쉬어서 로그인이 풀렸습니다')
    expect(screen.getByTestId('at').textContent).toBe('/write')
    expect((screen.getByLabelText('본문') as HTMLTextAreaElement).value).toBe('회의 다녀와서 이어 쓴 두 번째 문단')
    expect((screen.getByLabelText('아이디') as HTMLInputElement).value).toBe('biz1')

    fireEvent.change(screen.getByLabelText('비밀번호'), { target: { value: 'pw' } })
    await act(async () => fireEvent.click(screen.getByRole('button', { name: '로그인하고 이어 쓰기' })))
    await waitFor(() => expect(screen.getByTestId('said').textContent).toBe('저장됨'))
    expect(calls.filter((c) => c === 'PUT /api/x')).toHaveLength(2)
    expect(screen.queryByText('오래 쉬어서 로그인이 풀렸습니다')).toBeNull()
    expect(screen.getByTestId('at').textContent).toBe('/write')
  })

  it('asks once for requests that find out together; 취소 leaves the page and fails them', async () => {
    const calls = server({
      'GET /api/auth/me': [json(200, BIZ)],
      'PUT /api/x': [ended()],
    })
    mount('/write')
    await waitFor(() => expect(calls).toContain('GET /api/auth/me'))
    fireEvent.click(screen.getByRole('button', { name: '저장' }))
    fireEvent.click(screen.getByRole('button', { name: '저장' }))
    await screen.findByText('오래 쉬어서 로그인이 풀렸습니다')
    expect(screen.getAllByText('오래 쉬어서 로그인이 풀렸습니다')).toHaveLength(1)

    fireEvent.click(screen.getByRole('button', { name: '취소' }))
    await waitFor(() => expect(screen.getByTestId('said').textContent).toBe('로그인이 필요합니다.'))
    expect(screen.getByTestId('at').textContent).toBe('/write')
    expect(screen.getByLabelText('본문')).toBeTruthy()
  })

  it('a wrong password stays in the dialog', async () => {
    server({
      'GET /api/auth/me': [json(200, BIZ)],
      'PUT /api/x': [ended()],
      'POST /api/auth/login': [json(401, { code: 'BAD_CREDENTIALS', message: '아이디 또는 비밀번호가 올바르지 않습니다.' })],
    })
    mount('/write')
    await waitFor(() => expect(screen.getByLabelText('본문')).toBeTruthy())
    await waitFor(() => expect(fetch).toHaveBeenCalled())
    fireEvent.click(screen.getByRole('button', { name: '저장' }))
    await screen.findByText('오래 쉬어서 로그인이 풀렸습니다')
    fireEvent.change(screen.getByLabelText('비밀번호'), { target: { value: 'bad' } })
    fireEvent.click(screen.getByRole('button', { name: '로그인하고 이어 쓰기' }))
    expect((await screen.findByRole('alert')).textContent).toBe('아이디 또는 비밀번호가 올바르지 않습니다.')
    expect(screen.getByText('오래 쉬어서 로그인이 풀렸습니다')).toBeTruthy()
  })
})
