import { expect, test, type Page } from '@playwright/test'
import { apiAs, loginAs, type ApiClient } from './support'

test.describe.configure({ mode: 'serial' })

const t = Date.now()
const tag = String(t).slice(-5)
const TEAM = `K5 신규팀 ${tag}`
const SOURCE = `업무 3 ${tag}`
const RULE = `관련 규정 ${tag}`
const BASELINE = `PM 기준선 ${tag}`
let admin: ApiClient
let pm: ApiClient
let projectId: number

const shot = (page: Page, name: string) =>
  page.screenshot({ path: process.env.SHOTS_DIR ? `${process.env.SHOTS_DIR}/${name}.png` : test.info().outputPath(`${name}.png`), fullPage: true })

test.beforeAll(async () => {
  admin = await apiAs('admin')
  pm = await apiAs('pm1')
  projectId = ((await admin.get('/api/projects')) as { id: number }[])[0].id
  // 업무 3: the team whose 화면 settings the new team takes.
  const source = (await admin.post(`/api/admin/projects/${projectId}/biz`, { code: `S${t}`, name: SOURCE })) as { id: number }
  const screen = `/api/admin/projects/${projectId}/templates/SCREEN`
  await admin.put(`${screen}/hidden`, { bizId: source.id, keys: ['job_no'] })
  await admin.post(`${screen}/fields`, { label: RULE, type: 'TEXT', required: false, bizId: source.id })
})

test.afterAll(async () => {
  for (const b of (await admin.get(`/api/projects/${projectId}/baselines`)) as { id: number; name: string }[]) {
    if (b.name === BASELINE) await admin.del(`/api/projects/${projectId}/baselines/${b.id}`)
  }
})

test('a PM lands on 현황, registers a team with two people, copies 업무 3\'s templates after a preview, and takes a 기준선', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })

  // 1. The first screen is 현황; 관리 holds registering a team and 사용 현황, not 의견.
  await loginAs(page, 'pm1')
  await expect(page).toHaveURL(/\/status$/)
  const manage = page.getByRole('heading', { name: '관리' }).locator('xpath=ancestor::section[1]')
  await expect(manage.getByRole('link')).toHaveText(['프로젝트 관리', '템플릿 관리', '사용자 관리', '사용 현황'])
  await shot(page, 'k5-pm-status')

  // 2. A new 업무; whether a 업무 is in use stays the admin's.
  await manage.getByRole('link', { name: '프로젝트 관리' }).click()
  const form = page.locator('form.inline-form').first()
  await form.getByLabel('코드').fill(`N${t}`)
  await form.getByLabel('이름').fill(TEAM)
  await form.getByRole('button', { name: '업무 추가' }).click()
  await expect(page.getByRole('textbox', { name: `N${t} 이름` })).toHaveValue(TEAM)
  await expect(page.getByRole('checkbox', { name: `N${t} 사용` })).toBeDisabled()

  // 3. Two people in it; 관리자 and PM are not offered.
  await page.goto('/admin/users')
  const add = page.getByRole('form', { name: '사용자 추가' })
  await expect(add.getByLabel('역할').locator('option')).toHaveText(['BA', '개발자', '현업', '조회'])
  for (const [login, name, role] of [[`k5a${tag}`, '신규 현업', '현업'], [`k5b${tag}`, '신규 BA', 'BA']]) {
    await add.getByLabel('아이디', { exact: true }).fill(login)
    await add.getByLabel('이름').fill(name)
    await add.getByLabel('역할').selectOption({ label: role })
    await add.getByLabel('업무').selectOption({ label: TEAM })
    await add.getByRole('button', { name: '사용자 추가' }).click()
    await expect(page.getByRole('table', { name: '이번에 만든 계정' })).toContainText(login)
  }
  await expect(page.getByRole('combobox', { name: 'admin 역할' })).toBeDisabled()
  await shot(page, 'k5-pm-users')

  // 4. 업무 3's 화면 settings, previewed then copied; the common fields stay read-only.
  await page.goto('/admin/templates')
  await page.getByRole('combobox', { name: '항목 유형' }).selectOption({ label: '화면' })
  await expect(page.getByRole('table', { name: '공통 칸' })).toContainText('업무번호')
  await expect(page.getByRole('textbox', { name: '업무번호 이름' })).toHaveCount(0)
  await page.getByRole('combobox', { name: '업무 선택' }).selectOption({ label: TEAM })
  await page.getByRole('combobox', { name: '복사해 올 업무' }).selectOption({ label: SOURCE })
  const preview = page.getByRole('table', { name: '복사하면 바뀌는 것' })
  const row = preview.getByRole('row', { name: /화면/ })
  await expect(row).toContainText('숨김업무번호')
  await expect(row).toContainText(`추가${RULE} (짧은 글)`)
  await shot(page, 'k5-pm-copy-preview')
  await page.getByRole('button', { name: /^고른 \d+종 복사$/ }).click()
  await expect(page.getByText(/종을 복사했습니다/)).toBeVisible()
  await expect(page.getByRole('checkbox', { name: '업무번호 숨김' })).toBeChecked()
  await expect(page.getByText(RULE, { exact: false }).first()).toBeVisible()
  const history = page.getByRole('list', { name: '복사 기록' })
  await expect(history.getByRole('listitem').first()).toContainText(`${SOURCE}에서 복사`)
  await shot(page, 'k5-pm-copied')

  // ...and undone, after it says what leaves the lists: only what the copy changed goes back.
  await history.getByRole('button', { name: '되돌리기', exact: true }).click()
  const ask = page.getByRole('alertdialog', { name: `${SOURCE}에서 복사한 것을 되돌릴까요?` })
  await expect(ask).toContainText(RULE)
  await expect(ask).toContainText('목록에서 빠집니다. 값이 있는 항목 0개.')
  await ask.getByRole('button', { name: '되돌리기' }).click()
  await expect(page.getByRole('checkbox', { name: '업무번호 숨김' })).not.toBeChecked()
  await expect(history.getByRole('listitem').first()).toContainText('되돌림')

  // 5. A 기준선, with no way to delete one.
  await page.getByRole('navigation', { name: '목록' }).getByRole('link', { name: '기준선', exact: true }).click()
  // the list first: when it comes back empty the page puts 현행 기준선 in the name, which would land in the middle of a fill
  await expect(page.getByRole('table', { name: '기준선 목록' }).or(page.getByText('아직 기준선이 없습니다.'))).toBeVisible()
  await page.getByLabel('새 기준선 이름').fill(BASELINE)
  await page.getByRole('button', { name: '기준선 만들기' }).click()
  const taken = page.getByRole('table', { name: '기준선 목록' }).getByRole('row', { name: new RegExp(BASELINE) })
  await expect(taken).toContainText('한피엠')
  await expect(taken.getByRole('button', { name: /삭제/ })).toHaveCount(0)
  await shot(page, 'k5-pm-baseline')
  const id = ((await pm.get(`/api/projects/${projectId}/baselines`)) as { id: number; name: string }[]).find((b) => b.name === BASELINE)!.id
  await expect(pm.del(`/api/projects/${projectId}/baselines/${id}`)).rejects.toThrow(/-> 403/)
})

test('a PM reads the 화면 list and edits nothing in it', async ({ page }) => {
  const ba1 = await apiAs('ba1')
  const name = `PM 읽기 ${tag}`
  const made = (await ba1.post(`/api/projects/${projectId}/batch`, { creates: [{ type: 'SCREEN', values: { name } }] })) as { createdIds: number[] }
  const id = made.createdIds[0]
  await ba1.post(`/api/projects/${projectId}/batch`, { moves: [{ itemId: id, afterId: null }] })

  const r = (await pm.post(`/api/projects/${projectId}/batch`, { edits: [{ itemId: id, field: 'name', value: '바꿈' }] })) as {
    rejected: { code: string }[]
  }
  expect(r.rejected.map((x) => x.code)).toEqual(['FORBIDDEN'])

  await loginAs(page, 'pm1')
  await page.goto('/lists/SCREEN')
  await expect(page.locator('section.listpage[data-live="true"]')).toBeVisible()
  await expect(page.getByRole('button', { name: '행 추가' })).toHaveCount(0)
  const row = await page.locator('[role=gridcell][data-col="name"]', { hasText: new RegExp(`^${name}$`) }).getAttribute('data-r')
  await expect(page.locator(`[role=gridcell][data-r="${row}"][data-col="name"]`)).toHaveAttribute('aria-readonly', 'true')
})
