import { expect, test, type Locator, type Page } from '@playwright/test'
import { apiAs, loginAs, type ApiClient } from './support'

test.describe.configure({ mode: 'serial' })

let ba1: ApiClient
let biz1: ApiClient
let projectId: number

test.beforeAll(async () => {
  ba1 = await apiAs('ba1')
  biz1 = await apiAs('biz1')
  projectId = ((await ba1.get('/api/projects')) as { id: number }[])[0].id
})

/** A new item made by `api`'s user, moved to the top of its list. */
async function topItem(api: ApiClient, type: string, name: string): Promise<number> {
  const r = (await api.post(`/api/projects/${projectId}/batch`, { creates: [{ type, values: { name } }] })) as {
    createdIds: (number | null)[]
    rejected: unknown[]
  }
  expect(r.rejected).toEqual([])
  const id = r.createdIds[0]!
  await api.post(`/api/projects/${projectId}/batch`, { moves: [{ itemId: id, afterId: null }] })
  return id
}

async function openList(page: Page, type: string, label: string): Promise<void> {
  await page.goto(`/lists/${type}`)
  await expect(page.locator('section.listpage[data-live="true"]')).toBeVisible()
  await expect(page.getByRole('grid', { name: label })).toBeVisible()
}

/** The cell under the column label in the row whose 요구사항명 or 화면명 is `name`. */
async function cellOf(page: Page, name: string, label: string): Promise<Locator> {
  const row = await page.locator('[role=gridcell][data-col="name"]', { hasText: new RegExp(`^${name}$`) }).getAttribute('data-r')
  const key = await page.getByRole('columnheader', { name: label, exact: true }).getAttribute('data-col')
  return page.locator(`[role=gridcell][data-r="${row}"][data-col="${key}"]`)
}

const sink = (page: Page) => page.getByRole('textbox', { name: '셀 입력' })

/** Clicks the cell and types: true when that opened the cell's editor. */
async function typeInto(page: Page, cell: Locator, text: string): Promise<boolean> {
  await cell.click()
  await page.keyboard.type(text)
  const editing = ((await sink(page).getAttribute('class')) ?? '').split(' ').includes('on')
  await page.keyboard.press(editing ? 'Enter' : 'Escape')
  return editing
}

test('a VIEWER gets no 행 추가 and no editor', async ({ page }) => {
  const name = `조회 ${Date.now()}`
  await topItem(ba1, 'SCREEN', name)
  await loginAs(page, 'viewer1')
  await openList(page, 'SCREEN', '화면')
  await expect(page.getByRole('button', { name: '행 추가' })).toHaveCount(0)
  const cell = await cellOf(page, name, '화면명')
  await expect(cell).toHaveAttribute('aria-readonly', 'true')
  expect(await typeInto(page, cell, '바꿈')).toBe(false)
  await cell.dblclick()
  await expect(sink(page)).not.toHaveClass(/\bon\b/)
  await expect(cell).toHaveText(name)
})

test('a 현업 edits the 현업 요구사항 they wrote, and not another one', async ({ page }) => {
  const tag = Date.now()
  const theirs = await topItem(ba1, 'BIZ_REQ', `남의 것 ${tag}`)
  const own = await topItem(biz1, 'BIZ_REQ', `내 것 ${tag}`)
  await loginAs(page, 'biz1')
  await openList(page, 'BIZ_REQ', '현업 요구사항')
  // One way to add a requirement: 요구사항 쓰기, which shows the 비슷한 요구사항 first.
  await expect(page.getByRole('link', { name: '요구사항 쓰기' })).toBeVisible()
  await expect(page.getByRole('button', { name: '행 추가' })).toHaveCount(0)

  const other = await cellOf(page, `남의 것 ${tag}`, '요구사항명')
  await expect(other).toHaveAttribute('aria-readonly', 'true')
  await expect(await cellOf(page, `남의 것 ${tag}`, '상태')).toHaveAttribute('aria-readonly', 'true')
  expect(await typeInto(page, other, '바꿈')).toBe(false)

  const mine = await cellOf(page, `내 것 ${tag}`, '요구사항명')
  await expect(mine).not.toHaveAttribute('aria-readonly', 'true')
  await mine.click()
  await page.keyboard.press('F2')
  await page.keyboard.type(' 고침')
  await page.keyboard.press('Enter')
  await expect.poll(async () => ((await biz1.get(`/api/items/${own}`)) as { name: string }).name).toBe(`내 것 ${tag} 고침`)
  expect(((await ba1.get(`/api/items/${theirs}`)) as { name: string }).name).toBe(`남의 것 ${tag}`)
})
