import { expect, test, type Browser, type Page } from '@playwright/test'
import { apiAs, loginAs, type ApiClient } from './support'

/**
 * L1 item 8 (D1 concern 6): a 문서's readable copy, which the 개발 명세, search and export read, holds an edit made just
 * before its only writer left: by closing the tab at once, or by a window shut with no page event (a crash, a killed
 * browser) a moment after the last key, before the server would ask for the copy (3 s).
 */
test.use({ viewport: { width: 1440, height: 900 } })

let ba1: ApiClient
let projectId: number
let mgId: number

test.beforeAll(async () => {
  ba1 = await apiAs('ba1')
  projectId = ((await ba1.get('/api/projects')) as { id: number }[])[0].id
  mgId = ((await ba1.get(`/api/projects/${projectId}/biz`)) as { id: number; code: string }[]).find((b) => b.code === 'MG')!.id
})

type Spec = { documents?: Record<string, { text: string }> }
const specText = async (id: number) => ((await ba1.get(`/api/items/${id}/spec`)) as Spec).documents?.[String(id)]?.text ?? ''

/** A 화면 whose 문서 ba1 has written a line in, its readable copy stored; the page left open on it. */
async function written(browser: Browser, t: number): Promise<{ id: number; page: Page }> {
  const r = (await ba1.post(`/api/projects/${projectId}/batch`, { creates: [{ type: 'SCREEN', values: { name: `닫는 탭 화면 ${t}`, biz: mgId } }] })) as {
    createdIds: number[]
  }
  const id = r.createdIds[0]
  const page = await (await browser.newContext()).newPage()
  await loginAs(page, 'ba1')
  await page.goto(`/items/${id}`)
  await page.getByRole('tab', { name: '문서' }).click()
  await expect(page.locator('.docstatus')).toHaveText('저장됨')
  await page.getByRole('textbox', { name: '문서' }).click()
  await page.keyboard.type(`첫 줄 ${t}`)
  await expect.poll(() => specText(id), { timeout: 15_000 }).toContain(`첫 줄 ${t}`)
  await page.keyboard.press('End')
  return { id, page }
}

test('an edit typed in a 문서 right before its writer closes the tab is in the 명세', async ({ browser }) => {
  const t = Date.now()
  const { id, page } = await written(browser, t)
  await page.keyboard.type(` 고친 말 ${t}`)
  await page.close({ runBeforeUnload: true })
  await page.context().close()
  await expect.poll(() => specText(id), { timeout: 10_000 }).toContain(`첫 줄 ${t} 고친 말 ${t}`)
})

test('an edit typed in a 문서 is in the 명세 when the window is shut with no page event 2 s after the last key', async ({ browser }) => {
  const t = Date.now()
  const { id, page } = await written(browser, t)
  await page.keyboard.type(` 고친 말 ${t}`)
  await expect(page.locator('.docstatus')).toHaveText('저장됨')
  await page.waitForTimeout(2000)
  await page.context().close()
  await expect.poll(() => specText(id), { timeout: 10_000 }).toContain(`첫 줄 ${t} 고친 말 ${t}`)
})
