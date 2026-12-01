import { mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, test, type Browser, type Locator, type Page } from '@playwright/test'
import { apiAs, loginAs, filterMenu, type ApiClient } from './support'

/*
 * The pictures of 도움말's 상황별 안내 (web/src/help/guides.ts), taken from the app as it is today. Run it after a screen
 * changes, then commit web/public/guide:
 *   GUIDE_SHOTS=1 npx playwright test guide-shots
 * It builds its own small 업무 (수신) so the pictures show a believable day, not other specs' rows.
 */
test.skip(!process.env.GUIDE_SHOTS, 'GUIDE_SHOTS=1 takes the 도움말 pictures')
test.describe.configure({ mode: 'serial' })
test.setTimeout(120_000)

const OUT = fileURLToPath(new URL('../public/guide/', import.meta.url))
const t = Date.now().toString(36).slice(-5).toUpperCase()

let admin: ApiClient
let ba1: ApiClient
let biz1: ApiClient
let projectId: number
let bizId: number
const ids: Record<string, number> = {}
/** Each user's 업무 before this spec: a second 업무 would open their lists on 전체 in the specs after it. */
const before: Record<number, number[]> = {}

const idOf = async (c: ApiClient) => ((await c.get('/api/auth/me')) as { id: number }).id

async function create(as: ApiClient, type: string, values: Record<string, unknown>): Promise<number> {
  const r = (await as.post(`/api/projects/${projectId}/batch`, { creates: [{ type, values: { biz: bizId, ...values } }] })) as {
    createdIds: (number | null)[]
    rejected: unknown[]
  }
  expect(r.rejected).toEqual([])
  return r.createdIds[0]!
}

const link = (type: string, fromId: number, toId: number) => ba1.post('/api/links', { type, fromId, toId, attrs: {} })
const edit = (as: ApiClient, itemId: number, field: string, value: unknown) =>
  as.post(`/api/projects/${projectId}/batch`, { edits: [{ itemId, field, value }] })

test.beforeAll(async () => {
  admin = await apiAs('admin')
  ba1 = await apiAs('ba1')
  biz1 = await apiAs('biz1')
  const dev1 = await apiAs('dev1')
  projectId = ((await ba1.get('/api/projects')) as { id: number }[])[0].id
  bizId = ((await admin.post(`/api/admin/projects/${projectId}/biz`, { code: `G${t}`, name: '수신' })) as { id: number }).id
  const assigned = (await admin.get(`/api/admin/projects/${projectId}/user-biz`)) as Record<string, number[]>
  for (const c of [ba1, biz1, dev1]) {
    const id = await idOf(c)
    before[id] = assigned[String(id)] ?? []
    await admin.put(`/api/admin/users/${id}/biz`, { bizIds: [...before[id], bizId] })
  }
  const dev1Id = await idOf(dev1)
  const biz1Id = await idOf(biz1)

  ids.goal = await create(ba1, 'GOAL', { name: '예금 해지 업무 개선' })
  ids.req1 = await create(biz1, 'BIZ_REQ', { name: '만기 전 해지 때 받을 이자를 미리 보기', 'fields.content': '고객이 만기 전에 해지하면 이자가 얼마인지 창구에서 바로 알려 줄 수 있어야 합니다.' })
  ids.req2 = await create(biz1, 'BIZ_REQ', { name: '통장 재발행 수수료 면제 대상 넓히기', 'fields.content': '65세 이상 고객은 통장 재발행 수수료를 받지 않습니다.' })
  for (const r of [ids.req1, ids.req2]) {
    await link('GOAL_REQ', ids.goal, r)
    await biz1.post(`/api/items/${r}/flow`, { action: 'SUBMIT', seenStatus: null })
  }
  ids.s1 = await create(ba1, 'SCREEN', { code: `SU${t}01`, name: '예금 해지', origin: 'CURRENT' })
  ids.s2 = await create(ba1, 'SCREEN', { code: `SU${t}02`, name: '통장 재발행', origin: 'CURRENT' })
  ids.s3 = await create(ba1, 'SCREEN', { code: `SU${t}03`, name: '해지 예상 이자', origin: 'NEW' })
  ids.s4 = await create(ba1, 'SCREEN', { code: `SU${t}04`, name: '예금 잔액 조회', origin: 'CURRENT' })
  ids.p1 = await create(ba1, 'PROGRAM', { code: `SUP${t}01`, name: '해지 이자 계산', origin: 'CURRENT' })
  ids.p2 = await create(ba1, 'PROGRAM', { code: `SUP${t}02`, name: '통장 발급 이력 조회', origin: 'CURRENT' })
  for (const id of [ids.s1, ids.p1]) await edit(ba1, id, 'owner', dev1Id)
  ids.ba = await create(ba1, 'BA_REQ', { name: '해지 화면에 예상 이자 보여 주기', 'fields.content': '예금 해지 화면에서 해지일을 고르면 받을 이자와 세금을 계산해 보여 준다.' })
  await link('REFINES', ids.req1, ids.ba)
  for (const to of [ids.s1, ids.s3, ids.p1]) await link('REQ_ITEM', ids.ba, to)
  await ba1.post(`/api/items/${ids.req1}/flow`, { action: 'START_ANALYSIS', seenStatus: null })
  await ba1.post(`/api/items/${ids.ba}/flow`, {
    action: 'REQUEST_CONFIRM', seenStatus: null, recipients: [biz1Id], text: '해지 화면에서 예상 이자를 보여 주는 것으로 정리했습니다. 맞는지 봐 주세요.',
  })
  // a change to the BA 요구사항 after the 산출물 were linked: their 담당자 dev1 gets 영향확인
  await edit(ba1, ids.ba, 'fields.content', '예금 해지 화면에서 해지일을 고르면 받을 이자와 세금, 중도해지 이율을 계산해 보여 준다.')
  mkdirSync(OUT, { recursive: true })
})

test.afterAll(async () => {
  for (const [id, bizIds] of Object.entries(before)) await admin.put(`/api/admin/users/${id}/biz`, { bizIds })
})

async function as(browser: Browser, login: string): Promise<Page> {
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage()
  await loginAs(page, login)
  return page
}

/** Opens `path` with the top bar's 업무 on 수신. */
async function go(page: Page, path: string): Promise<void> {
  await page.goto(path)
  const bar = page.locator('header.top select[aria-label="업무"]')
  await expect(bar.locator('option').nth(1)).toBeAttached()
  if ((await bar.locator(`option[value="${bizId}"]`).count()) === 0) return
  if ((await bar.inputValue()) !== String(bizId)) await bar.selectOption(String(bizId))
}

async function list(page: Page, type: string): Promise<void> {
  await go(page, `/lists/${type}`)
  await expect(page.locator('section.listpage[data-live="true"]')).toBeVisible()
}

/** The picture `name`.jpg, with `mark` framed so the step's control stands out. */
async function shot(page: Page, name: string, mark?: Locator): Promise<void> {
  if (mark) {
    await mark.first().scrollIntoViewIfNeeded()
    await mark.first().evaluate((el) => {
      el.setAttribute('data-guide-mark', '')
      ;(el as HTMLElement).style.setProperty('outline', '3px solid #e8590c')
      ;(el as HTMLElement).style.setProperty('outline-offset', '2px')
    })
  }
  await page.waitForTimeout(400)
  await page.screenshot({ path: `${OUT}${name}.jpg`, type: 'jpeg', quality: 80 })
  await page.evaluate(() => document.querySelectorAll<HTMLElement>('[data-guide-mark]').forEach((el) => {
    el.style.removeProperty('outline')
    el.style.removeProperty('outline-offset')
    el.removeAttribute('data-guide-mark')
  }))
}

test('현업: 요구사항 쓰기와 확인요청', async ({ browser }) => {
  const page = await as(browser, 'biz1')
  await list(page, 'BIZ_REQ')
  await shot(page, 'biz-list', page.getByRole('link', { name: '요구사항 쓰기' }))

  await go(page, '/write')
  await page.getByLabel(/^요구사항 이름/).fill('해지 확인증에 중도해지 이율 넣기')
  await page.getByRole('main').getByLabel(/^업무/).selectOption(String(bizId))
  await page.getByLabel(/^요청 부서/).fill('수신업무팀')
  await page.getByRole('textbox', { name: '요구 내용' }).click()
  await page.keyboard.type('해지 확인증에 적용한 중도해지 이율을 함께 찍어 주세요. 고객 문의가 많습니다.')
  await shot(page, 'biz-write', page.getByRole('button', { name: '제출' }))

  await go(page, '/')
  await shot(page, 'biz-home', page.getByText('해지 화면에 예상 이자 보여 주기').first())

  await go(page, `/items/${ids.ba}`)
  await shot(page, 'biz-confirm', page.getByRole('button', { name: /^확인/ }))
  await page.context().close()
})

test('BA: 정리하고 산출물 잇기', async ({ browser }) => {
  const page = await as(browser, 'ba1')
  await list(page, 'BIZ_REQ')
  await shot(page, 'ba-biz-list')

  await list(page, 'BA_REQ')
  // the grid draws the columns in view: move right until 산출물 is drawn
  const grid = page.getByRole('grid', { name: 'BA 요구사항' })
  const outputs = page.getByRole('columnheader', { name: '산출물', exact: true })
  for (let i = 0; i < 20 && (await outputs.count()) === 0; i++) await grid.evaluate((g) => g.scrollBy({ left: 240 }))
  await shot(page, 'ba-list', outputs)

  await go(page, `/items/${ids.ba}`)
  await shot(page, 'ba-item')

  await list(page, 'SCREEN')
  await shot(page, 'current-screens', page.getByRole('columnheader', { name: '구분', exact: true }))
  await page.context().close()
})

test('개발자: 영향확인과 개발 명세', async ({ browser }) => {
  const page = await as(browser, 'dev1')
  await go(page, '/')
  const bell = page.locator('.bell').getByRole('button', { name: /^알림/ })
  await bell.click()
  await expect(page.getByRole('dialog', { name: '알림' })).toBeVisible()
  await shot(page, 'dev-bell', page.getByRole('dialog', { name: '알림' }))
  await page.keyboard.press('Escape')

  await list(page, 'PROGRAM')
  await (await filterMenu(page, '영향확인 필요')).click()
  await expect(page.locator('header.listhead .viewcount')).toHaveText('1')
  // 보기 open again over the narrowed list: the item checked
  const impact = await filterMenu(page, '영향확인 필요')
  await expect(impact).toHaveAttribute('aria-checked', 'true')
  await shot(page, 'dev-impact', impact)

  await go(page, `/items/${ids.ba}/spec`)
  await shot(page, 'dev-spec')
  await page.context().close()
})

test('PM: 현황과 기준선', async ({ browser }) => {
  const page = await as(browser, 'pm1')
  await go(page, '/status')
  await expect(page.getByRole('main').getByRole('table').first()).toBeVisible()
  await shot(page, 'pm-status')

  await go(page, '/baselines')
  await shot(page, 'pm-baselines', page.getByRole('button', { name: '기준선 만들기' }))
  await page.context().close()
})
