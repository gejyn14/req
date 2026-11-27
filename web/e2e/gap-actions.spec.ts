import { expect, test, type Browser, type Locator, type Page } from '@playwright/test'
import { apiAs, loginAs, type ApiClient } from './support'

test.describe.configure({ mode: 'serial' })

const t = Date.now()
const SCREENS = 260
const code = (n: number) => `SCR-K${t}-${String(n).padStart(3, '0')}`
const baCode = `REQ-B-K${t}`
let admin: ApiClient
let projectId: number
let here: { id: number; name: string }
let baId: number
const before = new Map<number, number[]>()

test.beforeAll(async () => {
  admin = await apiAs('admin')
  const ba1 = await apiAs('ba1')
  projectId = ((await ba1.get('/api/projects')) as { id: number }[])[0].id
  here = (await admin.post(`/api/admin/projects/${projectId}/biz`, { code: `K${t}`, name: `누락 정리 ${t}` })) as { id: number; name: string }
  const userBiz = (await admin.get(`/api/admin/projects/${projectId}/user-biz`)) as Record<string, number[]>
  const id = ((await ba1.get('/api/auth/me')) as { id: number }).id
  before.set(id, userBiz[String(id)] ?? [])
  await admin.put(`/api/admin/users/${id}/biz`, { bizIds: [...before.get(id)!, here.id] })

  const creates = [
    { type: 'BA_REQ', values: { code: baCode, name: `누락 정리 BA 요구사항 ${t}`, biz: here.id } },
    ...Array.from({ length: SCREENS }, (_, i) => ({ type: 'SCREEN', values: { code: code(i + 1), name: `신규 화면 ${i + 1}`, biz: here.id, origin: 'NEW' } })),
  ]
  const r = (await admin.post(`/api/projects/${projectId}/batch`, { creates })) as { createdIds: (number | null)[]; rejected: unknown[] }
  expect(r.rejected).toEqual([])
  baId = r.createdIds[0]!
})

test.afterAll(async () => {
  for (const [id, bizIds] of before) await admin.put(`/api/admin/users/${id}/biz`, { bizIds })
})

async function person(browser: Browser, login: string): Promise<Page> {
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage()
  await loginAs(page, login)
  return page
}

const list = `/trace-matrix?tab=gaps&gap=NEW_WITHOUT_REQ`
const newTab = (page: Page) => page.getByRole('tablist', { name: '누락 종류' }).getByRole('tab', { name: /요구사항 없는 신규 항목/ })
const chosen = (page: Page) => page.getByRole('toolbar', { name: '고른 항목' }).locator('[aria-live]')

/** The row's box, scrolled into the drawn window first: only the rows in view are drawn. */
async function boxOf(page: Page, n: number, from: number): Promise<Locator> {
  await page.locator('.matrixbox').evaluate((el, top) => (el.scrollTop = top), Math.max(0, (n - from) * 34 - 200))
  const box = page.getByRole('checkbox', { name: `${code(n)} 고르기` })
  await expect(box).toBeVisible()
  return box
}

test('a BA links 200 화면 to one BA 요구사항 and sets 50 aside, and the 누락 counts drop by 250', async ({ browser }) => {
  const page = await person(browser, 'ba1')
  await page.goto(`${list}&biz=${here.id}`)
  await expect(newTab(page)).toHaveText(`요구사항 없는 신규 항목 ${SCREENS}`)
  await expect(chosen(page)).toHaveText('0건 선택')

  await (await boxOf(page, 1, 1)).click()
  await (await boxOf(page, 200, 1)).click({ modifiers: ['Shift'] })
  await expect(chosen(page)).toHaveText('200건 선택')
  await page.screenshot({ path: test.info().outputPath('gaps-chosen-1440.png') })

  await page.getByRole('button', { name: '요구사항에 연결' }).click()
  const link = page.getByRole('dialog', { name: '요구사항에 연결' })
  await link.getByRole('combobox', { name: '요구사항', exact: true }).fill(baCode)
  await link.getByRole('option', { name: new RegExp(baCode) }).click()
  await page.screenshot({ path: test.info().outputPath('gaps-link-dialog-1440.png') })
  const started = Date.now()
  await link.getByRole('button', { name: '200건 연결' }).click()
  await expect(link).toBeHidden()
  await expect(newTab(page)).toHaveText(`요구사항 없는 신규 항목 ${SCREENS - 200}`)
  test.info().annotations.push({ type: 'link 200, click to list', description: `${Date.now() - started} ms` })
  await expect(page.getByRole('checkbox', { name: `${code(1)} 고르기` })).toHaveCount(0)

  await (await boxOf(page, 201, 201)).click()
  await (await boxOf(page, 250, 201)).click({ modifiers: ['Shift'] })
  await expect(chosen(page)).toHaveText('50건 선택')
  await page.getByRole('button', { name: '해당 없음', exact: true }).click()
  const aside = page.getByRole('dialog', { name: '해당 없음' })
  await aside.getByRole('button', { name: '50건 해당 없음' }).click()
  await expect(aside.getByRole('alert')).toHaveText('사유를 적어 주세요.')
  await aside.getByRole('textbox', { name: '사유' }).fill('공통 팝업이라 요구사항이 따로 없습니다')
  await page.screenshot({ path: test.info().outputPath('gaps-set-aside-dialog-1440.png') })
  await aside.getByRole('button', { name: '50건 해당 없음' }).click()
  await expect(aside).toBeHidden()
  await expect(newTab(page)).toHaveText(`요구사항 없는 신규 항목 ${SCREENS - 250} 해당 없음 50`)

  await page.getByRole('group', { name: '누락과 해당 없음' }).getByRole('button', { name: '해당 없음 50' }).click()
  const setAside = page.getByRole('table', { name: '해당 없음' })
  const first = setAside.locator('tbody tr:not(.spacer)').first()
  await expect(first).toContainText(code(201))
  await expect(first).toContainText('공통 팝업이라 요구사항이 따로 없습니다')
  await expect(first).toContainText('김민준')
  await page.screenshot({ path: test.info().outputPath('gaps-not-applicable-1440.png') })

  // The 200 are linked to the BA 요구사항 on the server, not just gone from the page.
  const links = (await admin.get(`/api/items/${baId}/links`)) as { links: { type: string; fromId: number }[] }
  expect(links.links.filter((l) => l.type === 'REQ_ITEM' && l.fromId === baId)).toHaveLength(200)

  await page.goto(`/status?biz=${here.id}&missing=NEW_WITHOUT_REQ`)
  const gaps = page.getByRole('table', { name: '누락 점검' })
  await expect(gaps.getByRole('link', { name: `${here.name} 해당 없음 50` })).toBeVisible()
  await expect(gaps.getByRole('link', { name: `${here.name} 요구사항 없는 신규 항목 화면 ${SCREENS - 250}` })).toBeVisible()
  await expect(gaps.getByRole('columnheader').last()).toHaveText('해당 없음')
  await gaps.scrollIntoViewIfNeeded()
  await page.screenshot({ path: test.info().outputPath('status-not-applicable-1440.png') })
  await gaps.getByRole('link', { name: `${here.name} 해당 없음 50` }).click()
  await expect(page.getByRole('table', { name: '해당 없음' })).toBeVisible()

  // The 이력 of a set-aside item says who set it aside and why.
  const history = (await admin.get(`/api/items/${(await idOf(code(201)))}/history`)) as { field: string | null; newValue: unknown }[]
  expect(history.some((h) => h.field === 'not_applicable' && JSON.stringify(h.newValue).includes('공통 팝업'))).toBe(true)
  await page.context().close()
})

test('a BA opens a row and comes back to the same scroll and the same rows chosen', async ({ browser }) => {
  const page = await person(browser, 'ba1')
  // The 해당 없음 list of the 50: long enough to scroll.
  await page.goto(`${list}&biz=${here.id}&na=1`)
  await expect(page.getByRole('table', { name: '해당 없음' })).toContainText(code(201))
  await (await boxOf(page, 240, 201)).click()
  const top = await page.locator('.matrixbox').evaluate((el) => el.scrollTop)
  expect(top).toBeGreaterThan(0)
  await page.getByRole('link', { name: code(242), exact: true }).click()
  await expect(page).toHaveURL(/\/items\/\d+/)
  await page.goBack()
  await expect(page.getByRole('checkbox', { name: `${code(240)} 고르기` })).toBeChecked()
  await expect(chosen(page)).toHaveText('1건 선택')
  expect(await page.locator('.matrixbox').evaluate((el) => el.scrollTop)).toBe(top)
  await page.context().close()
})

test('a 현업 sees the list but nothing to choose or act on', async ({ browser }) => {
  const page = await person(browser, 'biz1')
  await page.goto(`${list}&biz=${here.id}`)
  await expect(newTab(page)).toContainText(`요구사항 없는 신규 항목 ${SCREENS - 250}`)
  await expect(page.getByRole('table', { name: '요구사항 없는 신규 항목' })).toContainText(code(251))
  await expect(page.getByRole('checkbox')).toHaveCount(0)
  await expect(page.getByRole('button', { name: '요구사항에 연결' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '해당 없음', exact: true })).toHaveCount(0)
  await page.context().close()
})

async function idOf(c: string): Promise<number> {
  const r = (await admin.get(`/api/projects/${projectId}/search?q=${encodeURIComponent(c)}&types=SCREEN&comments=false&limit=1`)) as {
    items: { item: { id: number; code: string } }[]
  }
  const hit = r.items.find((h) => h.item.code === c)
  expect(hit).toBeTruthy()
  return hit!.item.id
}
