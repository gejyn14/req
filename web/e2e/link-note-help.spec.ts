import { expect, test } from '@playwright/test'
import { apiAs, loginAs, type ApiClient } from './support'

/*
 * 연결 메모 (a note on a 요구사항 → 산출물 link), 칸 설명 (help text under an input, behind a ? in the list header) and
 * 다시 알림's days. The nightly reminder itself is covered by the server's RemindersTest: a browser cannot move the clock.
 */
test.describe.configure({ mode: 'serial' })

const t = Date.now().toString(36).toUpperCase()
let admin: ApiClient
let ba1: ApiClient
let projectId: number
let baId: number
let screenId: number
let screenCode = ''

test.beforeAll(async () => {
  admin = await apiAs('admin')
  ba1 = await apiAs('ba1')
  projectId = ((await ba1.get('/api/projects')) as { id: number }[])[0].id
  const r = (await admin.post(`/api/projects/${projectId}/batch`, {
    creates: [
      { type: 'BA_REQ', values: { name: `연결 메모 ${t}`, 'fields.content': '한도 조회 칸을 더한다' } },
      { type: 'SCREEN', values: { name: `메모 화면 ${t}`, origin: 'CURRENT' } },
    ],
  })) as { createdIds: number[]; rejected: unknown[] }
  expect(r.rejected).toEqual([])
  ;[baId, screenId] = r.createdIds
  screenCode = ((await admin.get(`/api/items/${screenId}`)) as { code: string }).code
  await admin.post('/api/links', { type: 'REQ_ITEM', fromId: baId, toId: screenId, attrs: {} })
})

test.afterAll(async () => {
  const screenField = { label: '메뉴 경로', options: {}, required: false, help: '' }
  await admin.patch(`/api/admin/projects/${projectId}/templates/SCREEN/fields/menu_path`, screenField)
  await admin.patch(`/api/admin/projects/${projectId}/templates/BIZ_REQ/fields/requester_dept`, { label: '요청 부서', options: {}, required: false, help: '' })
  await admin.put(`/api/admin/projects/${projectId}/remind-days`, { days: 3 })
})

test('a note written on one end of a link shows on the other end and in 개발 명세', async ({ page }) => {
  await loginAs(page, 'admin')
  await page.goto(`/items/${baId}`)
  await page.getByRole('tab', { name: '연결' }).click()
  const note = page.getByRole('textbox', { name: `${screenCode} 연결 메모` })
  await note.fill('조회 조건에 등급을 더한다')
  await note.press('Enter')
  await expect.poll(async () => {
    const links = ((await admin.get(`/api/items/${baId}/links`)) as { links: { type: string; attrs: { note?: string } }[] }).links
    return links.find((l) => l.type === 'REQ_ITEM')?.attrs.note
  }).toBe('조회 조건에 등급을 더한다')

  await page.goto(`/items/${screenId}`)
  await page.getByRole('tab', { name: '연결' }).click()
  await expect(page.getByRole('textbox', { name: /연결 메모$/ })).toHaveValue('조회 조건에 등급을 더한다')

  await page.goto(`/items/${screenId}/spec`)
  await expect(page.getByRole('region', { name: 'BA 요구사항' }).locator('.specnote')).toHaveText('조회 조건에 등급을 더한다')
})

test('a 칸 설명 written in 템플릿 관리 shows behind a ? in the list header and as a caption in 요구사항 쓰기', async ({ page }) => {
  await loginAs(page, 'admin')
  await page.goto('/admin/templates')
  await page.getByRole('combobox', { name: '항목 유형' }).selectOption({ label: '화면' })
  const box = page.getByRole('textbox', { name: '메뉴 경로 설명' })
  await box.fill('화면이 나오는 메뉴를 > 로 이어 씁니다.')
  await box.blur()
  await expect.poll(async () => {
    const tpl = (await admin.get(`/api/projects/${projectId}/templates/SCREEN`)) as { fields: { key: string; help: string | null }[] }
    return tpl.fields.find((f) => f.key === 'menu_path')?.help
  }).toBe('화면이 나오는 메뉴를 > 로 이어 씁니다.')

  await page.goto('/lists/SCREEN')
  await expect(page.locator('section.listpage[data-live="true"]')).toBeVisible()
  const mark = page.getByRole('button', { name: '메뉴 경로 설명' })
  await expect(mark).toHaveText('?')
  await expect(mark).toHaveAccessibleDescription('화면이 나오는 메뉴를 > 로 이어 씁니다.')

  await admin.patch(`/api/admin/projects/${projectId}/templates/BIZ_REQ/fields/requester_dept`,
    { label: '요청 부서', options: {}, required: false, help: '팀 이름까지 씁니다.' })
  await loginAs(page, 'biz1')
  await page.goto('/write')
  await expect(page.getByText('팀 이름까지 씁니다.')).toBeVisible()
  await expect(page.getByLabel('요청 부서')).toHaveAccessibleDescription('팀 이름까지 씁니다.')
})

test('the admin sets after how many days a waiting 확인요청 is told again', async ({ page }) => {
  await loginAs(page, 'admin')
  await page.goto('/admin/project')
  const days = page.getByRole('spinbutton', { name: '다시 알림 일수' })
  await expect(days).toHaveValue('3')
  await days.fill('5')
  await days.blur()
  await expect(page.getByText('저장됨')).toBeVisible()
  const project = ((await admin.get('/api/projects')) as { id: number; remindDays: number }[]).find((p) => p.id === projectId)
  expect(project?.remindDays).toBe(5)
})
