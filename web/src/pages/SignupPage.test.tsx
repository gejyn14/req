import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, expect, test, vi } from 'vitest'
import { api, ApiError } from '../api/http'
import { LoginPage } from './LoginPage'
import { SENT, SignupPage } from './SignupPage'

vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ login: vi.fn() }) }))

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const mount = () => render(<MemoryRouter><SignupPage /></MemoryRouter>)
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label, { exact: true }), { target: { value } })

function fill(again = 'Ch0sen!pass1') {
  type('아이디', 'new1')
  type('이름', '새사람')
  type('부서', '수신팀')
  type('비밀번호', 'Ch0sen!pass1')
  type('비밀번호 확인', again)
  fireEvent.click(screen.getByRole('radio', { name: '현업' }))
}

test('the login page leads to 회원 가입 under its box', () => {
  render(<MemoryRouter><LoginPage /></MemoryRouter>)
  const link = screen.getByRole('link', { name: '회원 가입' })
  expect(link.getAttribute('href')).toBe('/signup')
  expect(link.closest('form'), 'under the box, not in it').toBeNull()
})

test('offers the four roles a person may ask for, and sends nothing until each box is filled', () => {
  mount()
  expect(screen.getAllByRole('radio').map((r) => r.parentElement?.textContent)).toEqual(['현업', 'BA', '개발자', '조회'])
  const send = screen.getByRole('button', { name: '가입 신청' }) as HTMLButtonElement
  expect(send.disabled).toBe(true)
  fill()
  expect(send.disabled).toBe(false)
})

test('a 비밀번호 확인 that differs is said at once, and nothing is sent', () => {
  const post = vi.spyOn(api, 'post')
  mount()
  fill('Other!pass2')
  fireEvent.click(screen.getByRole('button', { name: '가입 신청' }))
  expect(screen.getByRole('alert').textContent).toBe('비밀번호와 비밀번호 확인이 다릅니다.')
  expect(post).not.toHaveBeenCalled()
})

test('sends the request and says an admin approves it', async () => {
  const post = vi.spyOn(api, 'post').mockResolvedValue({})
  mount()
  fill()
  fireEvent.click(screen.getByRole('button', { name: '가입 신청' }))
  await waitFor(() => expect(post).toHaveBeenCalledWith('/api/auth/signup',
    { login: 'new1', displayName: '새사람', department: '수신팀', password: 'Ch0sen!pass1', role: 'BUSINESS' }))
  expect((await screen.findByRole('status')).textContent).toBe(SENT)
  expect(SENT).toBe('가입 신청을 보냈습니다. 관리자가 승인하면 로그인할 수 있습니다.')
  expect(screen.getByRole('link', { name: '로그인 화면으로' }).getAttribute('href')).toBe('/login')
})

test('a refusal (a taken 아이디, the password policy) shows the server\'s words and keeps what was typed', async () => {
  vi.spyOn(api, 'post').mockRejectedValue(new ApiError(409, 'DUPLICATE_LOGIN', '이미 쓰고 있는 아이디입니다. 다른 아이디를 정하세요.'))
  mount()
  fill()
  fireEvent.click(screen.getByRole('button', { name: '가입 신청' }))
  expect((await screen.findByRole('alert')).textContent).toBe('이미 쓰고 있는 아이디입니다. 다른 아이디를 정하세요.')
  expect((screen.getByLabelText('아이디', { exact: true }) as HTMLInputElement).value).toBe('new1')
})
