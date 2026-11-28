import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test'
import { apiAs, loginAs, type ApiClient } from './support'

/**
 * The one dialog in the browser: it opens as a modal, holds the keyboard, closes on Esc and gives the focus back to the
 * button that opened it. A list inside it (the @ picker) takes the first Esc.
 */
test.describe.configure({ mode: 'serial' })
test.use({ viewport: { width: 1440, height: 900 } })

/** With SHOTS_DIR set, the screenshots are kept there. */
const shotPath = (name: string) => (process.env.SHOTS_DIR ? `${process.env.SHOTS_DIR}/${name}.png` : test.info().outputPath(`${name}.png`))

const t = Date.now()
let admin: ApiClient
let ba1: ApiClient
let projectId: number
let bizId: number
let baIds: number[] = []
let baId: number

test.beforeAll(async () => {
  admin = await apiAs('admin')
  ba1 = await apiAs('ba1')
  projectId = ((await ba1.get('/api/projects')) as { id: number }[])[0].id
  bizId = ((await admin.post(`/api/admin/projects/${projectId}/biz`, { code: `DG${t % 100000}`, name: `대화상자 ${t}` })) as { id: number }).id
  baId = ((await ba1.get('/api/auth/me')) as { id: number }).id
  baIds = ((await admin.get(`/api/admin/projects/${projectId}/user-biz`)) as Record<string, number[]>)[String(baId)] ?? []
  await admin.put(`/api/admin/users/${baId}/biz`, { bizIds: [...baIds, bizId] })
})

test.afterAll(async () => {
  await admin.put(`/api/admin/users/${baId}/biz`, { bizIds: baIds })
})

/** Closed after each test: an open one keeps ba1 on a list cell, and presence.spec then sees ba1's mark. */
const opened: BrowserContext[] = []
test.afterEach(async () => {
  for (const c of opened.splice(0)) await c.close()
})

async function signedIn(browser: Browser, login: string): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  opened.push(context)
  const page = await context.newPage()
  await loginAs(page, login)
  return page
}

const inDialog = (page: Page) => page.evaluate(() => document.activeElement?.closest('dialog[open]') !== null)

test('a dialog opened by keyboard keeps Tab inside it, and Esc gives the focus back to its button', async ({ browser }) => {
  const page = await signedIn(browser, 'biz1')
  await page.goto('/')
  const button = page.getByRole('button', { name: '의견 보내기' })
  await button.focus()
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog', { name: '의견 보내기' })
  await expect(dialog.getByRole('textbox', { name: '의견' })).toBeFocused()
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press('Tab')
    expect(await page.evaluate(() => document.activeElement === document.body || document.activeElement?.closest('dialog[open]') !== null),
      `Tab ${i + 1} stays in the dialog`).toBe(true)
  }
  await page.keyboard.press('Shift+Tab')
  expect(await inDialog(page)).toBe(true)
  await page.screenshot({ path: shotPath('m1-dialog-focus-1440') })
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(button).toBeFocused()
})

test('the first Esc in a question closes the @ list, the second the dialog, and the focus is back on 질문', async ({ browser }) => {
  const r = (await ba1.post(`/api/projects/${projectId}/batch`, { creates: [{ type: 'SCREEN', values: { biz: bizId, name: `질문할 화면 ${t}` } }] })) as {
    createdIds: number[]
  }
  const id = r.createdIds[0]
  const code = ((await ba1.get(`/api/items/${id}`)) as { code: string }).code
  const page = await signedIn(browser, 'dev1')
  await page.goto(`/items/${id}/spec`)
  const ask = page.getByRole('button', { name: `${code} 질문`, exact: true })
  await ask.focus()
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog', { name: `${code} 질문` })
  const box = dialog.getByRole('textbox', { name: '질문' })
  await expect(box).toBeFocused()
  await page.keyboard.type('@김')
  await expect(dialog.getByRole('listbox', { name: '사용자 선택' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog.getByRole('listbox', { name: '사용자 선택' })).toBeHidden()
  await expect(dialog).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(ask).toBeFocused()
})

test('a column menu opened from the grid by Alt+↓ moves by arrows, and Esc puts the focus back in the grid', async ({ browser }) => {
  const page = await signedIn(browser, 'ba1')
  await page.goto('/lists/SCREEN')
  await expect(page.locator('section.listpage[data-live="true"]')).toBeVisible()
  await page.getByRole('gridcell').first().click()
  const sink = page.getByRole('textbox', { name: '셀 입력' })
  await expect(sink).toBeFocused()
  await page.keyboard.press('Alt+ArrowDown')
  const menu = page.getByRole('menu')
  await expect(menu.getByRole('menuitem').first()).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(menu.getByRole('menuitem', { name: '내림차순 정렬' })).toBeFocused()
  await page.keyboard.press('End')
  await page.screenshot({ path: shotPath('m1-menu-focus-1440') })
  await page.keyboard.press('Escape')
  await expect(menu).toBeHidden()
  await expect(sink).toBeFocused()
  await page.keyboard.press('ArrowRight')
  await page.screenshot({ path: shotPath('m1-grid-focus-1440') })
})

test('the bell opens by keyboard with the focus on its tabs; arrows move between them, and Esc gives the focus back to the bell', async ({ browser }) => {
  const page = await signedIn(browser, 'ba1')
  await page.goto('/')
  const bell = page.locator('.bell').getByRole('button', { name: /^알림/ })
  await bell.focus()
  await page.keyboard.press('Enter')
  const panel = page.getByRole('dialog', { name: '알림' })
  await expect(panel.getByRole('tab', { name: /^알림/ })).toBeFocused()
  await page.keyboard.press('ArrowRight')
  await expect(panel.getByRole('tab', { name: /^확인 대기/ })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(panel).toBeHidden()
  await expect(bell).toBeFocused()
})
