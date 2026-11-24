import { expect, test, type Locator, type Page } from '@playwright/test'
import { apiAs, loginAs, type ApiClient } from './support'

test.describe.configure({ mode: 'serial' })

let ba1: ApiClient
let projectId: number

test.beforeAll(async () => {
  ba1 = await apiAs('ba1')
  projectId = ((await ba1.get('/api/projects')) as { id: number }[])[0].id
})

async function topScreen(name: string): Promise<number> {
  const batch = (b: unknown) => ba1.post(`/api/projects/${projectId}/batch`, b) as Promise<{ createdIds: (number | null)[]; rejected: unknown[] }>
  const r = await batch({ creates: [{ type: 'SCREEN', values: { name } }] })
  expect(r.rejected).toEqual([])
  const id = r.createdIds[0]!
  await batch({ moves: [{ itemId: id, afterId: null }] })
  return id
}

async function openScreens(page: Page): Promise<Locator> {
  await page.goto('/lists/SCREEN')
  await expect(page.locator('section.listpage[data-live="true"]')).toBeVisible()
  const grid = page.getByRole('grid', { name: '화면' })
  await expect(grid).toBeVisible()
  return grid
}

async function cell(page: Page, row: number, label: string): Promise<Locator> {
  const key = await page.getByRole('columnheader', { name: label, exact: true }).getAttribute('data-col')
  return page.locator(`[role=gridcell][data-r="${row}"][data-col="${key}"]`)
}

test('the cell ba1 is on shows dev1 an outline in ba1\'s color with the tag 김민준 within a second', async ({ browser }) => {
  const id = await topScreen(`보는 중 ${Date.now()}`)
  const a = await (await browser.newContext()).newPage()
  const b = await (await browser.newContext()).newPage()
  await loginAs(a, 'ba1')
  await loginAs(b, 'dev1')
  await openScreens(a)
  await openScreens(b)

  await (await cell(a, 0, '화면명')).click()
  const t0 = Date.now()
  const mark = b.locator(`.pmark[data-cell="${id}|name"]`)
  await expect(mark).toBeVisible({ timeout: 1000 })
  expect(Date.now() - t0).toBeLessThan(1000)
  await expect(mark.locator('.ptag')).toHaveText('김민준')
  const color = await mark.evaluate((el) => getComputedStyle(el).borderTopColor)
  const width = await mark.evaluate((el) => getComputedStyle(el).borderTopWidth)
  expect(width).toBe('2px')
  await expect(b.getByRole('list', { name: '보는 사람' }).getByTitle('김민준')).toBeVisible()
  const avatarColor = await b.getByRole('list', { name: '보는 사람' }).getByTitle('김민준').evaluate((el) => getComputedStyle(el).backgroundColor)
  expect(avatarColor).toBe(color)

  // ba1 moves one cell right: the outline follows; ba1 leaves the list: it goes.
  await a.keyboard.press('ArrowRight')
  await expect(b.locator(`.pmark[data-cell="${id}|biz"]`)).toBeVisible({ timeout: 1000 })
  await expect(mark).toHaveCount(0)
  await a.getByRole('link', { name: '프로그램' }).click()
  await expect(b.locator('.pmark')).toHaveCount(0, { timeout: 2000 })
  await a.context().close()
  await b.context().close()
})
