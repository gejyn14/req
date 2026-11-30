import { expect, test } from '@playwright/test'
import { apiAs, loginAs } from './support'

test('new user must change password then lands in the app', async ({ page }) => {
  const tmp = await (await apiAs('admin')).createUser({ login: `e2e${Date.now()}`, role: 'BA' })
  await page.goto('/')
  await page.getByLabel('아이디', { exact: true }).fill(tmp.login)
  await page.getByLabel('비밀번호').fill(tmp.tempPassword)
  await page.getByRole('button', { name: '로그인' }).click()
  await expect(page).toHaveURL(/\/password$/)
  await page.getByLabel('현재 비밀번호').fill(tmp.tempPassword)
  await page.getByLabel('새 비밀번호', { exact: true }).fill('Chang3d!Pass99')
  await page.getByLabel('새 비밀번호 확인').fill('Chang3d!Pass99')
  await page.getByRole('button', { name: '변경' }).click()
  await expect(page.getByRole('link', { name: '요구사항 관리', exact: true })).toBeVisible()
  await expect(page).toHaveURL(/\/$/)
})

test('wrong password shows an error and stays on the login page', async ({ page }) => {
  await page.goto('/login')
  await page.getByLabel('아이디', { exact: true }).fill('viewer1')
  await page.getByLabel('비밀번호').fill('not-the-password')
  await page.getByRole('button', { name: '로그인' }).click()
  await expect(page.getByRole('alert')).toContainText('올바르지 않습니다')
  await expect(page).toHaveURL(/\/login$/)
})

test('admin adds a user on the user admin page', async ({ page }) => {
  await loginAs(page, 'admin')
  await page.getByRole('link', { name: '사용자 관리' }).click()
  const login = `ui${Date.now()}`
  await page.getByLabel('아이디', { exact: true }).fill(login)
  await page.getByRole('button', { name: '사용자 추가' }).click()
  await expect(page.getByRole('status')).toContainText('임시 비밀번호')
  await expect(page.getByRole('cell', { name: login, exact: true }).first()).toBeVisible()
})
