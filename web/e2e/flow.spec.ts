import { expect, test, type Browser, type Locator, type Page } from '@playwright/test'
import { apiAs, loginAs, type ApiClient } from './support'

test.describe.configure({ mode: 'serial' })

let admin: ApiClient
let ba1: ApiClient
let biz1: ApiClient
let projectId: number
let mgId: number

test.beforeAll(async () => {
  admin = await apiAs('admin')
  ba1 = await apiAs('ba1')
  biz1 = await apiAs('biz1')
  projectId = ((await ba1.get('/api/projects')) as { id: number }[])[0].id
  mgId = ((await ba1.get(`/api/projects/${projectId}/biz`)) as { id: number; code: string }[]).find((b) => b.code === 'MG')!.id
})

const batch = (api: ApiClient, b: unknown) =>
  api.post(`/api/projects/${projectId}/batch`, b) as Promise<{ createdIds: (number | null)[]; rejected: unknown[] }>

/** A new requirement by `api`'s user in 업무 MG, at the top of its list. */
async function topItem(api: ApiClient, type: string, name: string): Promise<number> {
  const r = await batch(api, { creates: [{ type, values: { name, biz: mgId, 'fields.content': `${name}의 내용` } }] })
  expect(r.rejected).toEqual([])
  const id = r.createdIds[0]!
  expect((await batch(api, { moves: [{ itemId: id, afterId: null }] })).rejected).toEqual([])
  return id
}

const refines = (bizReq: number, baReq: number) => ba1.post('/api/links', { type: 'REFINES', fromId: bizReq, toId: baReq })
const flow = (api: ApiClient, id: number, action: string) => api.post(`/api/items/${id}/flow`, { action, seenStatus: null })
const statusOf = async (id: number) => ((await ba1.get(`/api/items/${id}`)) as { status: string }).status

async function signedIn(browser: Browser, login: string): Promise<Page> {
  // Wide enough that a list beside an open drawer still draws 상태, with 현행 시스템 shown.
  const page = await (await browser.newContext({ viewport: { width: 1600, height: 900 } })).newPage()
  await loginAs(page, login)
  return page
}

async function openList(page: Page, type: string, label: string): Promise<Locator> {
  await page.goto(`/lists/${type}`)
  await expect(page.locator('section.listpage[data-live="true"]')).toBeVisible()
  const grid = page.getByRole('grid', { name: label })
  await expect(grid).toBeVisible()
  return grid
}

const nameCell = (grid: Locator, name: string) => grid.locator('[role=gridcell][data-col="name"]', { hasText: new RegExp(`^${name}$`) })

/** The 상태 cell of the row named `name` (its row stays put: nothing is added above it while the test runs). */
async function statusCell(grid: Locator, name: string): Promise<Locator> {
  const cell = nameCell(grid, name)
  await expect(cell).toBeVisible()
  return grid.locator(`[role=gridcell][data-r="${await cell.getAttribute('data-r')}"][data-col="status"]`)
}

async function openDrawer(page: Page, grid: Locator, name: string): Promise<Locator> {
  await nameCell(grid, name).click()
  await page.keyboard.press('ControlOrMeta+Enter')
  const drawer = page.getByRole('complementary', { name: '항목 상세' })
  await expect(drawer.getByRole('tab', { name: '정보' })).toHaveAttribute('aria-selected', 'true')
  return drawer
}

async function rename(page: Page, grid: Locator, from: string, to: string): Promise<void> {
  await nameCell(grid, from).click()
  await page.keyboard.type(to)
  await page.keyboard.press('Enter')
  await expect(nameCell(grid, to)).toBeVisible()
}

test('a 현업 요구사항 is reflected within 1 s of the last 확인 of its BA 요구사항, and goes back when that changes', async ({ browser }) => {
  const stamp = Date.now()
  const bizName = `현업 흐름 ${stamp}`
  const baName = `BA 흐름 ${stamp}`
  const bizId = await topItem(biz1, 'BIZ_REQ', bizName)
  const baId = await topItem(ba1, 'BA_REQ', baName)

  // biz1 writes and submits.
  const b = await signedIn(browser, 'biz1')
  const bizOfB = await openList(b, 'BIZ_REQ', '현업 요구사항')
  const stripOfB = (await openDrawer(b, bizOfB, bizName)).getByRole('region', { name: '진행' })
  await expect(stripOfB.getByLabel('상태')).toHaveText('작성중')
  await stripOfB.getByRole('button', { name: '제출', exact: true }).click()
  await expect(stripOfB.getByLabel('상태')).toHaveText('제출')
  await expect(await statusCell(bizOfB, bizName)).toHaveText('제출')

  // ba1 watches both lists, links its BA 요구사항, and the 현업 요구사항 turns 분석중.
  const a = await signedIn(browser, 'ba1')
  const bizOfA = await openList(a, 'BIZ_REQ', '현업 요구사항')
  const bizStatus = await statusCell(bizOfA, bizName)
  const a2 = await a.context().newPage()
  const baOfA = await openList(a2, 'BA_REQ', 'BA 요구사항')
  const baStatus = await statusCell(baOfA, baName)
  await refines(bizId, baId)
  await expect(bizStatus).toHaveText('분석중')

  const stripOfA = (await openDrawer(a2, baOfA, baName)).getByRole('region', { name: '진행' })
  await stripOfA.getByRole('button', { name: '확인요청', exact: true }).click()
  const ask = a2.getByRole('dialog', { name: '확인요청' })
  await expect(ask.getByRole('button', { name: '최현업 빼기' })).toBeVisible() // asked first: whom (F30)
  await ask.getByRole('button', { name: '확인요청', exact: true }).click()
  await expect(stripOfA.getByLabel('상태')).toHaveText('확인요청')
  await expect(stripOfA.getByLabel('확인 회차').getByRole('listitem')).toHaveText(['최현업 대기'])
  await expect(baStatus).toHaveText('확인요청')

  // biz1 opens the BA 요구사항 and confirms it: the gate.
  await b.goto(`/items/${baId}`)
  const confirm = b.getByRole('region', { name: '진행' }).getByRole('button', { name: '확인', exact: true })
  await expect(confirm).toBeEnabled()
  await confirm.click()
  const once = b.getByRole('dialog', { name: '확인할까요?' }) // asked once (F24)
  const t0 = Date.now()
  await once.getByRole('button', { name: '확인', exact: true }).click()
  await expect(bizStatus).toHaveText('반영완료', { timeout: 1000 })
  const gate = Date.now() - t0
  console.log(`GATE: 반영완료 in ba1's list ${gate} ms after biz1's 확인`)
  test.info().annotations.push({ type: 'gate', description: `${gate} ms` })
  await expect(baStatus).toHaveText('확인완료', { timeout: 1000 })
  await expect(stripOfA.getByLabel('확인 회차').getByRole('listitem')).toHaveText(['최현업 확인'])

  // ba1 changes the BA 요구사항: it asks again, and the 현업 요구사항 goes back to 분석중.
  const changed = `${baName} 고침`
  await rename(a2, baOfA, baName, changed)
  await expect(baStatus).toHaveText('확인요청')
  await expect(bizStatus).toHaveText('분석중')
  await expect(stripOfA.getByLabel('확인 회차')).toContainText(/2차 확인요청입니다\. \S+님이 내용을 바꿔 다시 묻습니다\./)
  await expect(stripOfA.getByLabel('확인 회차').getByRole('listitem')).toHaveText(['최현업 대기'])
  expect(await statusOf(bizId)).toBe('분석중')

  await a.context().close()
  await b.context().close()
})

test('a BA edit during 확인요청 sends a 확인 already given back to 대기 (P3a)', async ({ page }) => {
  const stamp = Date.now()
  const baName = `다시 확인 ${stamp}`
  const fromBiz1 = await topItem(biz1, 'BIZ_REQ', `현업 하나 ${stamp}`)
  const fromAdmin = await topItem(admin, 'BIZ_REQ', `현업 둘 ${stamp}`)
  const baId = await topItem(ba1, 'BA_REQ', baName)
  await refines(fromBiz1, baId)
  await refines(fromAdmin, baId)
  await flow(ba1, baId, 'REQUEST_CONFIRM')
  await flow(biz1, baId, 'CONFIRM')

  await loginAs(page, 'ba1')
  const grid = await openList(page, 'BA_REQ', 'BA 요구사항')
  const drawer = await openDrawer(page, grid, baName)
  const strip = drawer.getByRole('region', { name: '진행' })
  const answers = strip.getByLabel('확인 회차').getByRole('listitem')
  const biz1Answer = answers.filter({ hasText: '최현업' })
  await expect(biz1Answer).toHaveText('최현업 확인')
  await expect(answers).toHaveCount(2)

  await rename(page, grid, baName, `${baName} 고침`)
  await expect(biz1Answer).toHaveText('최현업 대기')
  await expect(strip.getByLabel('상태')).toHaveText('확인요청')
  await expect(strip.getByLabel('확인 회차')).toContainText('1차 확인요청')

  await flow(admin, baId, 'CONFIRM')
  await expect(strip.getByLabel('상태')).toHaveText('확인요청')
  expect(await statusOf(baId)).toBe('확인요청')

  await drawer.getByRole('tab', { name: '이력' }).click()
  const history = drawer.getByRole('table', { name: '변경 이력' })
  await expect(history.locator('tbody tr', { hasText: '답변 초기화' })).toContainText('내용이 바뀌어 다시 확인할 사람: 최현업')
})

test('the 상태 of a 현업 요구사항 is read-only in the grid even for an ADMIN who wrote it (P1)', async ({ page }) => {
  const name = `상태 고정 ${Date.now()}`
  const id = await topItem(admin, 'BIZ_REQ', name)
  await loginAs(page, 'admin')
  const grid = await openList(page, 'BIZ_REQ', '현업 요구사항')
  const status = await statusCell(grid, name)
  await expect(status).toHaveText('작성중')
  await expect(status).toHaveAttribute('aria-readonly', 'true')
  await status.click()
  await page.keyboard.type('반려')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Escape')
  await expect(status).toHaveText('작성중')
  expect(await statusOf(id)).toBe('작성중')

  const strip = (await openDrawer(page, grid, name)).getByRole('region', { name: '진행' })
  await expect(strip.getByRole('button', { name: '제출', exact: true })).toBeEnabled()
})
