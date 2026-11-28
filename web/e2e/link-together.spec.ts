import { expect, test, type Page } from '@playwright/test'
import { apiAs, loginAs, type ApiClient } from './support'

/*
 * The BA's two ways to link less by hand: 같이 이을 산출물 on a BA 요구사항 (what its 화면 uses), and 요구사항에 잇기 on
 * the rows picked in a 산출물 list.
 */
test.describe.configure({ mode: 'serial' })

const t = Date.now().toString(36).toUpperCase()
const c = (s: string) => `LT${t}-${s}`
let admin: ApiClient
let ba1: ApiClient
let projectId: number
let bizId: number
let baId: number
let otherId: number
const ids: Record<string, number> = {}
const before = new Map<number, number[]>()

test.beforeAll(async () => {
  admin = await apiAs('admin')
  ba1 = await apiAs('ba1')
  projectId = ((await ba1.get('/api/projects')) as { id: number }[])[0].id
  bizId = ((await admin.post(`/api/admin/projects/${projectId}/biz`, { code: `L${t}`, name: `같이 잇기 ${t}` })) as { id: number }).id
  const me = ((await ba1.get('/api/auth/me')) as { id: number }).id
  const userBiz = (await admin.get(`/api/admin/projects/${projectId}/user-biz`)) as Record<string, number[]>
  before.set(me, userBiz[String(me)] ?? [])
  await admin.put(`/api/admin/users/${me}/biz`, { bizIds: [...before.get(me)!, bizId] })
  const made = [
    ['scr', 'SCREEN', c('SCR1'), '예금 해지'], ['scr2', 'SCREEN', c('SCR2'), '예금 조회'],
    ['pgm', 'PROGRAM', c('PGM1'), '해지 이자 계산'], ['tbl', 'TABLE', c('TB1'), '예금 계좌'],
    ['ba', 'BA_REQ', c('REQ1'), '해지 화면에 예상 이자'], ['other', 'BA_REQ', c('REQ2'), '조회 화면 정리'],
  ] as const
  const r = (await ba1.post(`/api/projects/${projectId}/batch`, {
    creates: made.map(([, type, code, name]) => ({ type, values: { code, name, biz: bizId, origin: 'CURRENT' } })),
  })) as { createdIds: (number | null)[]; rejected: unknown[] }
  expect(r.rejected).toEqual([])
  made.forEach(([key], i) => (ids[key] = r.createdIds[i]!))
  baId = ids.ba
  otherId = ids.other
  await ba1.post('/api/links', { type: 'USES', fromId: ids.scr, toId: ids.pgm, attrs: {} })
  await ba1.post('/api/links', { type: 'USES', fromId: ids.pgm, toId: ids.tbl, attrs: { crud: 'R' } })
  await ba1.post('/api/links', { type: 'REQ_ITEM', fromId: baId, toId: ids.scr, attrs: {} })
})

test.afterAll(async () => {
  for (const [id, bizIds] of before) await admin.put(`/api/admin/users/${id}/biz`, { bizIds })
})

const linkedTo = async (reqId: number) =>
  ((await ba1.get(`/api/items/${reqId}/links`)) as { links: { type: string; toId: number }[] }).links
    .filter((l) => l.type === 'REQ_ITEM').map((l) => l.toId).sort()

async function cell(page: Page, code: string, label: string) {
  const r = await page.locator('[role=gridcell][data-col=code]').filter({ hasText: new RegExp(`^${code}$`) }).getAttribute('data-r')
  const key = await page.getByRole('columnheader', { name: label, exact: true }).getAttribute('data-col')
  return page.locator(`[role=gridcell][data-r="${r}"][data-col="${key}"]`)
}

test('a BA links what the 화면 uses with one 잇기 on the BA 요구사항', async ({ page }) => {
  await loginAs(page, 'ba1')
  await page.goto(`/items/${baId}`)
  await page.getByRole('tab', { name: '연결' }).click()
  const box = page.getByRole('region', { name: '같이 이을 산출물' })
  await expect(box.getByText(c('PGM1'))).toBeVisible()
  await expect(box.getByText(c('TB1'))).toBeVisible()
  await expect(box.getByText(`${c('SCR1')}에서 사용`)).toHaveCount(2)
  await box.getByRole('button', { name: '고른 2건 잇기' }).click()
  await expect(box).toHaveCount(0)
  expect(await linkedTo(baId)).toEqual([ids.scr, ids.pgm, ids.tbl].sort((a, b) => a - b))
})

test('a BA picks two 화면 rows and links them to one BA 요구사항 at once', async ({ page }) => {
  await loginAs(page, 'ba1')
  await page.goto(`/lists/SCREEN?biz=${bizId}`)
  await expect(page.locator('section.listpage[data-live="true"]')).toBeVisible()
  await (await cell(page, c('SCR1'), '화면명')).click()
  await (await cell(page, c('SCR2'), '화면명')).click({ modifiers: ['Shift'] })
  await page.getByRole('button', { name: '요구사항에 잇기' }).click()
  const dialog = page.getByRole('dialog', { name: '요구사항에 연결' })
  await dialog.getByRole('combobox', { name: '요구사항', exact: true }).fill(c('REQ2'))
  await dialog.getByRole('option', { name: new RegExp(c('REQ2')) }).click()
  await dialog.getByRole('button', { name: '2건 연결' }).click()
  await expect(page.getByText(`2건을 ${c('REQ2')}에 연결했습니다.`)).toBeVisible()
  expect(await linkedTo(otherId)).toEqual([ids.scr, ids.scr2].sort((a, b) => a - b))
})
