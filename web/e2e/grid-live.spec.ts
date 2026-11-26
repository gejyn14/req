import { expect, test, type Locator, type Page } from '@playwright/test'
import { apiAs, ensureTwoSystems, loginAs, type ApiClient } from './support'

test.describe.configure({ mode: 'serial' })

let ba1: ApiClient
let projectId: number

test.beforeAll(async () => {
  ba1 = await apiAs('ba1')
  projectId = ((await ba1.get('/api/projects')) as { id: number }[])[0].id
  await ensureTwoSystems(projectId)
})

/** A new 화면 in ba1's 업무 (증거금), moved to the top of the list: row 0 however many screens earlier runs left. */
async function topScreen(name: string): Promise<number> {
  const r = (await ba1.post(`/api/projects/${projectId}/batch`, { creates: [{ type: 'SCREEN', values: { name } }] })) as {
    createdIds: (number | null)[]
    rejected: unknown[]
  }
  expect(r.rejected).toEqual([])
  const id = r.createdIds[0]!
  await ba1.post(`/api/projects/${projectId}/batch`, { moves: [{ itemId: id, afterId: null }] })
  return id
}

async function nameOf(id: number): Promise<string | null> {
  return ((await ba1.get(`/api/items/${id}`)) as { name: string | null }).name
}

/** Opens the 화면 list and waits until it is subscribed, so live changes reach it. */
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

const sink = (page: Page) => page.getByRole('textbox', { name: '셀 입력' })

test('edit appears for the other user', async ({ browser }) => {
  const id = await topScreen(`실시간 ${Date.now()}`)
  const a = await (await browser.newContext()).newPage()
  const b = await (await browser.newContext()).newPage()
  await loginAs(a, 'ba1')
  await loginAs(b, 'dev1')
  await openScreens(a)
  await openScreens(b)

  const name = `live-${Date.now()}`
  await (await cell(a, 0, '화면명')).click()
  await a.keyboard.type(name)
  const seenByB = (await cell(b, 0, '화면명'))
  await a.keyboard.press('Enter')
  await expect(seenByB).toHaveText(name, { timeout: 1000 })
  await expect(await cell(a, 0, '화면명')).toHaveText(name)
  await expect.poll(() => nameOf(id)).toBe(name)
  await a.context().close()
  await b.context().close()
})

test('Korean IME composition starts an edit without losing the first syllable', async ({ page }) => {
  const id = await topScreen(`IME ${Date.now()}`)
  await loginAs(page, 'ba1')
  const grid = await openScreens(page)
  const target = await cell(page, 0, '화면명')
  await target.click() // idle, not editing
  await expect(grid).toHaveAttribute('data-active', '0:name')
  await expect(sink(page)).not.toHaveClass(/\bon\b/)

  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Input.imeSetComposition', { text: '가', selectionStart: 1, selectionEnd: 1 })
  await cdp.send('Input.insertText', { text: '가' })
  await cdp.send('Input.imeSetComposition', { text: '나', selectionStart: 1, selectionEnd: 1 })
  await cdp.send('Input.insertText', { text: '나' })
  await page.keyboard.press('Enter')

  await expect(await cell(page, 0, '화면명')).toHaveText('가나')
  await expect.poll(() => nameOf(id)).toBe('가나')
})

test('Enter moves down, Tab moves right, Esc cancels', async ({ page }) => {
  const second = await topScreen(`둘째 ${Date.now()}`)
  const first = await topScreen(`첫째 ${Date.now()}`)
  await loginAs(page, 'ba1')
  const grid = await openScreens(page)

  await (await cell(page, 0, '화면명')).click()
  await page.keyboard.type('E1')
  await page.keyboard.press('Enter')
  await expect(grid).toHaveAttribute('data-active', '1:name')
  await expect(await cell(page, 0, '화면명')).toHaveText('E1')

  await page.keyboard.type('T1')
  await page.keyboard.press('Tab')
  await expect(grid).toHaveAttribute('data-active', '1:biz')
  await expect(await cell(page, 1, '화면명')).toHaveText('T1')

  await page.keyboard.press('Shift+Tab')
  await expect(grid).toHaveAttribute('data-active', '1:name')
  await page.keyboard.type('zzz')
  await expect(sink(page)).toHaveClass(/\bon\b/)
  await page.keyboard.press('Escape')
  await expect(sink(page)).not.toHaveClass(/\bon\b/)
  await expect(grid).toHaveAttribute('data-active', '1:name')
  await expect(await cell(page, 1, '화면명')).toHaveText('T1')

  await page.keyboard.press('F2') // F2 edits the current value instead of replacing it
  await page.keyboard.type('+')
  await page.keyboard.press('Enter')
  await expect(await cell(page, 1, '화면명')).toHaveText('T1+')

  await expect.poll(() => nameOf(first)).toBe('E1')
  await expect.poll(() => nameOf(second)).toBe('T1+')
})

test('the active cell stays on its item when rows are inserted above, and Enter moves on from that item', async ({ page }) => {
  const second = await topScreen(`다음 ${Date.now()}`)
  const first = await topScreen(`대상 ${Date.now()}`)
  await loginAs(page, 'ba1')
  const grid = await openScreens(page)
  await (await cell(page, 0, '화면명')).click()
  await expect(grid).toHaveAttribute('data-active', '0:name')

  const above = `위 ${Date.now()}`
  await topScreen(above) // another client inserts a row above, over REST
  await expect(await cell(page, 0, '화면명')).toHaveText(above)
  await expect(grid).toHaveAttribute('data-active', '1:name') // still on the same item

  await page.keyboard.type('v1')
  const aboveAgain = `위 다시 ${Date.now()}`
  await topScreen(aboveAgain) // and again while the editor is open
  await expect(await cell(page, 0, '화면명')).toHaveText(aboveAgain)
  await page.keyboard.press('Enter')
  await page.keyboard.type('v2')
  await page.keyboard.press('Enter')

  await expect.poll(() => nameOf(first)).toBe('v1')
  await expect.poll(() => nameOf(second)).toBe('v2')
})

test('non-admins see 담당자 and 현행 시스템 by name', async ({ page }) => {
  const id = await topScreen(`이름 ${Date.now()}`)
  const r = (await ba1.post(`/api/projects/${projectId}/batch`, {
    edits: [{ itemId: id, field: 'owner', value: 'ba1' }, { itemId: id, field: 'system', value: 'WINGS+' }],
  })) as { rejected: unknown[] }
  expect(r.rejected).toEqual([])
  await loginAs(page, 'dev1')
  await openScreens(page)
  await expect(await cell(page, 0, '담당자')).toHaveText('김민준')
  await expect(await cell(page, 0, '현행 시스템')).toHaveText('WINGS+')
})
