import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { LoginPage } from './LoginPage'

const login = vi.fn()
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ login }) }))

beforeEach(() => {
  localStorage.clear()
  login.mockReset().mockResolvedValue({ mustChangePassword: false })
})

afterEach(cleanup)
const mount = () => render(<MemoryRouter><LoginPage /></MemoryRouter>)
const box = () => screen.getByRole('checkbox', { name: '아이디 저장' }) as HTMLInputElement
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
const submit = () => fireEvent.click(screen.getByRole('button', { name: '로그인' }))

test('아이디 저장 ticked at login keeps the 아이디 for next time', async () => {
  mount()
  expect(box().checked).toBe(false)
  type('아이디', 'ba1')
  type('비밀번호', 'pw')
  fireEvent.click(box())
  submit()
  await waitFor(() => expect(localStorage.getItem('req.savedLogin')).toBe('ba1'))
})

test('a saved 아이디 is filled in, the box is ticked and the cursor waits in 비밀번호', async () => {
  localStorage.setItem('req.savedLogin', 'ba1')
  mount()
  expect((screen.getByLabelText('아이디') as HTMLInputElement).value).toBe('ba1')
  expect(box().checked).toBe(true)
  expect(document.activeElement).toBe(screen.getByLabelText('비밀번호'))
})

test('unticking 아이디 저장 forgets the 아이디 at the next login', async () => {
  localStorage.setItem('req.savedLogin', 'ba1')
  mount()
  fireEvent.click(box())
  type('비밀번호', 'pw')
  submit()
  await waitFor(() => expect(login).toHaveBeenCalledWith('ba1', 'pw'))
  expect(localStorage.getItem('req.savedLogin')).toBeNull()
})

test('a failed login keeps what was saved before', async () => {
  localStorage.setItem('req.savedLogin', 'ba1')
  login.mockRejectedValue(new Error('no'))
  mount()
  fireEvent.click(box())
  type('비밀번호', 'pw')
  submit()
  await screen.findByText('로그인하지 못했습니다. 잠시 뒤 다시 해 보세요.')
  expect(localStorage.getItem('req.savedLogin')).toBe('ba1')
})
