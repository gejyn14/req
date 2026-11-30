import { expect, test } from '@playwright/test'
import { apiAs, type ApiClient } from './support'

test.describe.configure({ mode: 'serial' })

const t = Date.now()
const CODE = `BA${String(t).slice(-6)}`
const NAME = `BA가 만든 업무 ${String(t).slice(-5)}`
const REQ = `새 업무의 요구사항 ${t}`
let admin: ApiClient
let projectId: number

test.beforeAll(async () => {
  admin = await apiAs('admin')
  projectId = ((await admin.get('/api/projects')) as { id: number }[])[0].id
})

/** The 업무 this spec made, out of everyone's top bar again. */
test.afterAll(async () => {
  const made = ((await admin.get(`/api/admin/projects/${projectId}/biz`)) as { id: number; code: string }[]).find((b) => b.code === CODE)
  if (made) await admin.patch(`/api/admin/projects/${projectId}/biz/${made.id}`, { active: false })
})

test('a BA adds a 업무 in 프로젝트 관리, has it in the top bar at once, and writes a BA 요구사항 in it without signing in again', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  // A BA with no 업무 yet, its first password change done.
  const login = `bab${t}`
  const made = (await admin.post('/api/admin/users', { login, displayName: '새 BA', department: '신규팀', role: 'BA' })) as { tempPassword: string }
  await page.goto('/login')
  await page.getByLabel('아이디', { exact: true }).fill(login)
  await page.getByLabel('비밀번호').fill(made.tempPassword)
  await page.getByRole('button', { name: '로그인' }).click()
  await expect(page).toHaveURL(/\/password$/)
  await page.getByLabel('현재 비밀번호').fill(made.tempPassword)
  await page.getByLabel('새 비밀번호', { exact: true }).fill('Chang3d!Pass99')
  await page.getByLabel('새 비밀번호 확인').fill('Chang3d!Pass99')
  await page.getByRole('button', { name: '변경' }).click()
  await expect(page).toHaveURL(/\/$/)

  const nav = page.getByRole('navigation', { name: '목록' })
  // With no 업무 yet, BA 요구사항 says why there is no 행 추가 and where to make one.
  await nav.getByRole('link', { name: 'BA 요구사항', exact: true }).click()
  const note = page.getByRole('note')
  await expect(note).toContainText('담당 업무가 없어 추가할 수 없습니다.')
  await expect(page.getByRole('button', { name: '행 추가' })).toHaveCount(0)
  await expect(note.getByRole('link', { name: '프로젝트 관리' })).toHaveAttribute('href', '/admin/project')
  // 관리 holds 프로젝트 관리 alone, and that page the 업무 alone.
  const manage = nav.getByRole('heading', { name: '관리' }).locator('xpath=ancestor::section[1]')
  await expect(manage.getByRole('link')).toHaveText(['프로젝트 관리'])
  await manage.getByRole('link', { name: '프로젝트 관리' }).click()
  const table = page.getByRole('table', { name: '업무' })
  await expect(table).toBeVisible()
  await expect(table.getByRole('textbox')).toHaveCount(0)
  for (const heading of ['현행 시스템', '사용자별 업무']) await expect(page.getByRole('heading', { name: heading })).toHaveCount(0)

  const form = page.locator('form.inline-form').first()
  await form.getByLabel('코드').fill(CODE)
  await form.getByLabel('이름').fill(NAME)
  await form.getByRole('button', { name: '업무 추가' }).click()
  await expect(page.getByRole('textbox', { name: `${CODE} 이름` })).toHaveValue(NAME)
  await expect(page.getByRole('checkbox', { name: `${CODE} 사용` })).toBeDisabled()
  await expect(table.getByRole('textbox')).toHaveCount(1)

  // The top bar has it chosen, as the BA's one 업무; no reload since sign-in.
  await expect(page.getByRole('combobox', { name: '업무' }).locator('option:checked')).toHaveText(NAME)

  // A BA 요구사항 in it, from the menu.
  await nav.getByRole('link', { name: 'BA 요구사항', exact: true }).click()
  await expect(page.locator('section.listpage[data-live="true"]')).toBeVisible()
  const grid = page.getByRole('grid', { name: 'BA 요구사항' })
  await page.getByRole('button', { name: '행 추가' }).click()
  await expect(grid).toHaveAttribute('data-active', /^\d+:/)
  const r = Number((await grid.getAttribute('data-active'))!.split(':')[0])
  await grid.locator(`[role=gridcell][data-r="${r}"][data-col="name"]`).click()
  await page.keyboard.type(REQ)
  await page.keyboard.press('Enter')
  const biz = ((await admin.get(`/api/admin/projects/${projectId}/biz`)) as { id: number; code: string }[]).find((b) => b.code === CODE)!
  const items = async () => ((await admin.get(`/api/projects/${projectId}/items?type=BA_REQ`)) as { items: { name: string | null; bizId: number | null }[] })
    .items.filter((i) => i.name === REQ)
  await expect.poll(async () => (await items()).map((i) => i.bizId)).toEqual([biz.id])
})
