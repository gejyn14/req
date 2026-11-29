import { expect, test, type Locator, type Page } from '@playwright/test'
import { apiAs, loginAs, type ApiClient } from './support'

/** The codes a link cell lets a person read: its chips, and those "외 N건" names on hover. */
const codesIn = (cell: Locator) => cell.evaluate((el) => [...el.querySelectorAll('.chip')]
  .flatMap((c) => (c.classList.contains('chipmore') ? (c.getAttribute('title') ?? '').split(', ') : [c.textContent ?? '']))
  .sort())

/**
 * I1: IT 요건, a list of their own, in a 업무 of its own. A BA writes one in the grid (분류 성능, a 비기능 requirement),
 * links it to two 프로그램 by typing their codes into 산출물, and finds it in the 추적표 and in a 프로그램's 개발 명세;
 * a 개발자 of the 업무 moves its status but cannot set 확정. With SHOTS_DIR set, the screens are kept there at 1440 px.
 */
test.describe.configure({ mode: 'serial' })
test.use({ viewport: { width: 1440, height: 900 } })

const t = Date.now()
const NAME = `조회 응답 2초 이내 ${t}`
const SIGN_OFF = '확정은 그 업무의 BA나 관리자가 정합니다.'
const SIGNED_OFF = '확정된 IT 요건은 그 업무의 BA나 관리자만 고칩니다.'
let admin: ApiClient
let ba1: ApiClient
let dev1: ApiClient
let projectId: number
let bizId: number
let goalId: number
let goalCode: string
let spareCode: string
let programs: number[] = []
const pgm = (i: number) => `IP${t}${i}`
const kept = new Map<number, number[]>()

const shot = (page: Page, name: string) =>
  page.screenshot({ path: process.env.SHOTS_DIR ? `${process.env.SHOTS_DIR}/${name}.png` : test.info().outputPath(`${name}.png`) })

async function batch(creates: { type: string; values: Record<string, unknown> }[]): Promise<number[]> {
  const r = (await ba1.post(`/api/projects/${projectId}/batch`, { creates })) as { createdIds: number[]; rejected: unknown[] }
  expect(r.rejected).toEqual([])
  return r.createdIds
}

interface Item { id: number; code: string; name: string | null; status: string | null; fields: Record<string, unknown> }

async function itReqs(): Promise<Item[]> {
  const list = (await ba1.get(`/api/projects/${projectId}/items?type=IT_REQ`)) as { items: Item[] }
  return list.items.filter((i) => i.name === NAME)
}

async function assign(client: ApiClient): Promise<void> {
  const me = ((await client.get('/api/auth/me')) as { id: number }).id
  const before = ((await admin.get(`/api/admin/projects/${projectId}/user-biz`)) as Record<string, number[]>)[String(me)] ?? []
  kept.set(me, before)
  await admin.put(`/api/admin/users/${me}/biz`, { bizIds: [...before, bizId] })
}

test.beforeAll(async () => {
  admin = await apiAs('admin')
  ba1 = await apiAs('ba1')
  dev1 = await apiAs('dev1')
  projectId = ((await ba1.get('/api/projects')) as { id: number }[])[0].id
  bizId = ((await admin.post(`/api/admin/projects/${projectId}/biz`, { code: `I${t}`, name: `IT 요건 ${t}` })) as { id: number }).id
  await assign(ba1)
  await assign(dev1)
  programs = await batch([0, 1].map((i) => ({ type: 'PROGRAM', values: { biz: bizId, code: pgm(i), name: `잔고 조회 ${i}` } })))
  goalId = (await batch([{ type: 'GOAL', values: { name: `빠른 원장 ${t}` } }]))[0]
  goalCode = ((await ba1.get(`/api/items/${goalId}`)) as Item).code
  // one more, with nothing under it: the 누락 a BA sets aside
  const spare = (await batch([{ type: 'IT_REQ', values: { biz: bizId, name: `공통 코드 캐시 ${t}`, 'fields.category': '기타' } }]))[0]
  spareCode = ((await ba1.get(`/api/items/${spare}`)) as Item).code
})

test.afterAll(async () => {
  for (const [id, bizIds] of kept) await admin.put(`/api/admin/users/${id}/biz`, { bizIds })
})

test('a BA writes an IT 요건 in its list, links it to two 프로그램, and finds it in the 추적표 and the 개발 명세', async ({ page }) => {
  await loginAs(page, 'ba1')
  await page.getByRole('navigation', { name: '목록' }).getByRole('link', { name: 'IT 요건', exact: true }).click()
  await expect(page).toHaveURL(/\/lists\/IT_REQ/)
  await page.goto(`/lists/IT_REQ?biz=${bizId}`)
  await expect(page.locator('section.listpage[data-live="true"]')).toBeVisible()
  const grid = page.getByRole('grid', { name: 'IT 요건' })
  const cell = (r: number, col: string) => grid.locator(`[role=gridcell][data-r="${r}"][data-col="${col}"]`)
  await expect(page.getByRole('columnheader', { name: '요건명', exact: true })).toBeVisible()
  const row = async () => (await grid.locator('[role=gridcell][data-col="name"]').allTextContents()).indexOf(NAME)

  // 1. a row of its own: 요건명, then 분류 from its choices
  await page.getByRole('button', { name: '행 추가' }).click()
  await expect(grid).toHaveAttribute('data-active', /^\d+:/)
  const r = Number((await grid.getAttribute('data-active'))!.split(':')[0])
  await cell(r, 'name').click()
  await page.keyboard.type(NAME)
  await page.keyboard.press('Enter')
  await expect.poll(async () => (await itReqs()).length).toBe(1)
  const it = (await itReqs())[0]
  expect(it.code).toMatch(/^REQ-IT-/)
  expect(it.status).toBe('작성중')
  const at = await row()
  await cell(at, 'fields.category').click()
  await page.keyboard.type('성능')
  await page.keyboard.press('Enter')
  await expect.poll(async () => (await itReqs())[0].fields.category).toBe('성능')

  // 2. 산출물: the two 프로그램 by code, in one cell
  await grid.evaluate((el) => { el.scrollLeft = el.scrollWidth })
  await expect(page.getByRole('columnheader', { name: '산출물', exact: true })).toBeVisible()
  await cell(at, 'link:REQ_ITEM:out').click()
  await page.keyboard.type(`${pgm(0)}, ${pgm(1)}`)
  await page.keyboard.press('Enter')
  // both read in the cell: the codes that fit as chips, the rest named on "외 N건"'s hover
  await expect.poll(() => codesIn(cell(at, 'link:REQ_ITEM:out'))).toEqual([pgm(0), pgm(1)].sort())
  await ba1.post('/api/links', { type: 'GOAL_IT', fromId: goalId, toId: it.id, attrs: {} })
  await grid.evaluate((el) => { el.scrollLeft = 0 })
  await shot(page, 'i1-it-list')

  // 3. the 추적표: a row of its own, under its 추진 과제, with both 프로그램
  await page.goto(`/trace-matrix?biz=${bizId}`)
  const matrix = page.getByRole('table', { name: '요구사항추적표' })
  await expect(matrix.getByRole('columnheader', { name: 'BA 요구사항 · IT 요건' })).toBeVisible()
  const itRow = matrix.locator('tbody tr').filter({ has: page.getByRole('link', { name: it.code, exact: true }) })
  await expect(itRow).toContainText(pgm(0))
  await expect(itRow).toContainText(pgm(1))
  await expect(itRow).toContainText(goalCode)
  await shot(page, 'i1-matrix-row')

  // 4. 누락 점검: the other one has no 산출물; a BA sets it aside with why
  await page.goto(`/trace-matrix?biz=${bizId}&tab=gaps&gap=IT_WITHOUT_DELIVERABLE`)
  const gaps = page.getByRole('table', { name: '산출물 없는 IT 요건' })
  await expect(gaps).toContainText(spareCode)
  await expect(gaps).not.toContainText(it.code)
  await expect(page.getByRole('button', { name: '요구사항에 연결' })).toHaveCount(0)
  await page.getByRole('checkbox', { name: `${spareCode} 고르기` }).check()
  await shot(page, 'i1-matrix-gap')
  await page.getByRole('button', { name: '해당 없음', exact: true }).click()
  const aside = page.getByRole('dialog', { name: '해당 없음' })
  await expect(aside).toContainText('산출물이 필요 없는 항목')
  await aside.getByRole('textbox', { name: '사유' }).fill('설정값만 바꿉니다')
  await aside.getByRole('button', { name: '1건 해당 없음' }).click()
  await page.getByRole('group', { name: '누락과 해당 없음' }).getByRole('button', { name: '해당 없음 1' }).click()
  const setAside = page.getByRole('table', { name: '해당 없음' })
  await expect(setAside).toContainText(spareCode)
  await expect(setAside).toContainText('설정값만 바꿉니다')
  await shot(page, 'i1-matrix-set-aside')

  // 5. a 프로그램's 개발 명세 lists the IT 요건 above it, with its 분류
  await page.goto(`/items/${programs[0]}/spec`)
  const above = page.getByRole('region', { name: 'IT 요건' })
  await expect(above).toContainText(it.code)
  await expect(above).toContainText('분류 성능')
  const root = page.getByRole('region', { name: `${pgm(0)} 잔고 조회 0` })
  expect((await above.boundingBox())!.y).toBeLessThan((await root.boundingBox())!.y)
  await shot(page, 'i1-dev-spec')

  // 6. the 현황 counts it by 업무 and status
  await page.goto(`/status?biz=${bizId}`)
  const status = page.getByRole('table', { name: 'IT 요건' })
  await expect(status.getByRole('columnheader')).toHaveText(['업무', '작성중', '검토중', '확정', '합계', '구현 진행'])
  await expect(status.locator('tbody tr', { hasText: `IT 요건 ${t}` })).toContainText('0/2') // neither 프로그램 is 작성완료
  await expect(status.getByRole('link', { name: `IT 요건 ${t} IT 요건 작성중 2` })).toBeVisible()
  await shot(page, 'i1-status')
})

test('a 개발자 of the 업무 moves the IT 요건 to 검토중 but cannot set 확정, and is told who can', async ({ page }) => {
  const it = (await itReqs())[0]
  await loginAs(page, 'dev1')
  await page.goto(`/lists/IT_REQ?biz=${bizId}`)
  await expect(page.locator('section.listpage[data-live="true"]')).toBeVisible()
  const grid = page.getByRole('grid', { name: 'IT 요건' })
  const at = (await grid.locator('[role=gridcell][data-col="name"]').allTextContents()).indexOf(NAME)
  const status = grid.locator(`[role=gridcell][data-r="${at}"][data-col="status"]`)

  await status.click()
  await page.keyboard.type('검토중')
  await page.keyboard.press('Enter')
  await expect.poll(async () => (await itReqs())[0].status).toBe('검토중')

  await status.click()
  await page.keyboard.type('확정')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('status').filter({ hasText: SIGN_OFF })).toBeVisible()
  await expect(status).toHaveText('검토중')
  await shot(page, 'i1-dev-refused')
  expect((await itReqs())[0].status).toBe('검토중')

  // the server says the same to a 개발자 who skips the page
  const r = (await dev1.post(`/api/projects/${projectId}/batch`, { edits: [{ itemId: it.id, field: 'status', value: '확정' }] })) as {
    rejected: { message: string }[]
  }
  expect(r.rejected.map((x) => x.message)).toEqual([SIGN_OFF])

  // a BA of the 업무 sets it; then the 개발자's cell is closed
  const ok = (await ba1.post(`/api/projects/${projectId}/batch`, { edits: [{ itemId: it.id, field: 'status', value: '확정' }] })) as { rejected: unknown[] }
  expect(ok.rejected).toEqual([])
  await expect(status).toHaveText('확정')
  await status.click()
  await page.keyboard.type('작성중')
  await page.keyboard.press('Enter')
  await expect(status).toHaveText('확정')
  expect((await itReqs())[0].status).toBe('확정')
})

test('a 개발자 opens the 확정 IT 요건 and reads it with every field closed and why; the server refuses an edit too', async ({ page }) => {
  const it = (await itReqs())[0]
  expect(it.status).toBe('확정')
  await loginAs(page, 'dev1')
  await page.goto(`/items/${it.id}`)
  const panel = page.getByRole('region', { name: '항목 상세' })
  const form = panel.getByRole('form', { name: '정보' })
  await expect(form.getByRole('note')).toHaveText(SIGNED_OFF)
  await expect(form.getByLabel('요건명', { exact: true })).toHaveJSProperty('readOnly', true)
  // 근거 is empty, and no one here may fill it: named in the line of empty fields, not an empty box.
  await expect(form.getByLabel('비어 있는 칸')).toContainText('근거')
  await expect(form.locator('select')).toHaveCount(0)
  await shot(page, 'l1-it-signed-off-1440')

  await page.goto(`/lists/IT_REQ?biz=${bizId}`)
  await expect(page.locator('section.listpage[data-live="true"]')).toBeVisible()
  const grid = page.getByRole('grid', { name: 'IT 요건' })
  const at = (await grid.locator('[role=gridcell][data-col="name"]').allTextContents()).indexOf(NAME)
  await expect(grid.locator(`[role=gridcell][data-r="${at}"][data-col="name"]`)).toHaveAttribute('title', SIGNED_OFF)

  const r = (await dev1.post(`/api/projects/${projectId}/batch`, { edits: [{ itemId: it.id, field: 'name', value: '개발자가 고친 이름' }] })) as {
    rejected: { message: string }[]
  }
  expect(r.rejected.map((x) => x.message)).toEqual([SIGNED_OFF])
})

test('관리자 sees the IT 요건 template: its fields, and statuses fixed with who signs off', async ({ page }) => {
  await loginAs(page, 'admin')
  await page.goto('/admin/templates')
  await page.getByRole('combobox', { name: '항목 유형' }).selectOption({ label: 'IT 요건' })
  for (const label of ['분류', '내용', '근거', '우선순위']) await expect(page.getByRole('textbox', { name: `${label} 이름` })).toBeVisible()
  await expect(page.getByRole('textbox', { name: '분류 이름' })).toHaveAttribute('title', 'category')
  await expect(page.getByText('상태는 정해져 있습니다: 작성중 · 검토중 · 확정. 확정은 그 업무의 BA나 관리자가 정합니다.')).toBeVisible()
  await expect(page.getByRole('textbox', { name: '상태 목록' })).toHaveCount(0)
  await shot(page, 'i1-template')
})
