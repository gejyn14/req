import { expect, test, type Page } from '@playwright/test'
import { apiAs, BASE_URL, loginAs } from './support'

async function cell(page: Page, row: number, label: string) {
  const key = await page.getByRole('columnheader', { name: label, exact: true }).getAttribute('data-col')
  return page.locator(`[role=gridcell][data-r="${row}"][data-col="${key}"]`)
}

// Review Focus: no internet at runtime. The site is airgapped: every request, the socket included, stays on the app's origin.
test('the app makes no request outside its own origin', async ({ page }) => {
  const own = new URL(BASE_URL).host
  const outside: string[] = []
  await page.route('**/*', (r) => {
    const u = new URL(r.request().url())
    if (u.host !== own) {
      outside.push(u.href)
      return r.abort()
    }
    return r.continue()
  })
  page.on('websocket', (ws) => {
    if (new URL(ws.url()).host !== own) outside.push(ws.url())
  })

  // A 화면 of this run at the top of the list (row 0), so the panel and 연결 보기 have it to show.
  const ba1 = await apiAs('ba1')
  const projectId = ((await ba1.get('/api/projects')) as { id: number }[])[0].id
  const code = `OF${Date.now()}`
  const r = (await ba1.post(`/api/projects/${projectId}/batch`, { creates: [{ type: 'SCREEN', values: { code, name: '오프라인 화면' } }] })) as { createdIds: number[]; rejected: unknown[] }
  expect(r.rejected).toEqual([])
  await ba1.post(`/api/projects/${projectId}/batch`, { moves: [{ itemId: r.createdIds[0], afterId: null }] })

  await loginAs(page, 'ba1')

  // 화면 list
  await page.goto('/lists/SCREEN')
  await expect(page.locator('section.listpage[data-live="true"]')).toBeVisible()
  await expect(page.getByRole('grid', { name: '화면' })).toBeVisible()
  await expect(await cell(page, 0, '화면ID')).toHaveText(code)

  // the detail panel, every tab; 연결 shows 연결 보기
  await (await cell(page, 0, '화면명')).click()
  await page.keyboard.press('ControlOrMeta+Enter')
  const drawer = page.getByRole('region', { name: '항목 상세' })
  await expect(drawer.getByRole('heading', { level: 2 })).toContainText(code)
  for (const tab of [/^하위 항목/, /^댓글/, /^첨부/, /^이력/, /^연결/]) {
    await drawer.getByRole('tab', { name: tab }).click()
    await expect(drawer.getByRole('tab', { name: tab })).toHaveAttribute('aria-selected', 'true')
  }
  await expect(drawer.getByRole('region', { name: '연결 보기' }).locator('.traceroot')).toContainText(code)
  await page.goBack()
  await expect(page.getByRole('grid', { name: '화면' })).toBeVisible()

  // an export
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: '엑셀 내보내기' }).click()
  expect((await download).suggestedFilename()).toMatch(/\.xlsx$/)

  // the import page (its code loads on demand)
  await page.getByRole('link', { name: '엑셀 가져오기' }).click()
  await expect(page.getByRole('heading', { name: '화면 엑셀 가져오기' })).toBeVisible()

  expect(outside).toEqual([])
})
