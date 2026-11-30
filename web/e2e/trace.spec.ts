import { expect, test, type Locator, type Page } from '@playwright/test'
import { apiAs, BASE_URL, loginAs, type ApiClient } from './support'

test.describe.configure({ mode: 'serial' })

let ba1: ApiClient
let projectId: number

test.beforeAll(async () => {
  ba1 = await apiAs('ba1')
  projectId = ((await ba1.get('/api/projects')) as { id: number }[])[0].id
})

const batch = (b: unknown) => ba1.post(`/api/projects/${projectId}/batch`, b) as Promise<{ createdIds: (number | null)[]; rejected: unknown[] }>

async function create(type: string, values: Record<string, unknown>, top = false): Promise<number> {
  const r = await batch({ creates: [{ type, values }] })
  expect(r.rejected).toEqual([])
  const id = r.createdIds[0]!
  if (top) await batch({ moves: [{ itemId: id, afterId: null }] })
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

/** Scrolls the grid right until the column's header is drawn (columns are virtualized). */
async function scrollToHeader(page: Page, grid: Locator, label: string): Promise<void> {
  const header = page.getByRole('columnheader', { name: label, exact: true })
  await expect(async () => {
    if (await header.count() === 0) {
      await grid.evaluate((el) => {
        el.scrollLeft = el.scrollLeft + el.clientWidth / 2 >= el.scrollWidth - el.clientWidth ? 0 : el.scrollLeft + el.clientWidth / 2
      })
    }
    expect(await header.count()).toBe(1)
  }).toPass({ timeout: 15000 })
}

test('a USES link added in 연결 shows as a chip; the chip opens 연결 보기 at P1 with S1 upstream, and the user hops on and back', async ({ page }) => {
  const t = Date.now()
  const s1 = `S${t}`
  const p1 = `P${t}`
  const t1 = `T${t}`
  await create('SCREEN', { code: s1, name: '연결 화면' }, true)
  const pid = await create('PROGRAM', { code: p1, name: '연결 프로그램' })
  const tid = await create('TABLE', { code: t1, name: '연결 테이블' })
  await ba1.post('/api/links', { type: 'USES', fromId: pid, toId: tid, attrs: { crud: 'R' } })

  await loginAs(page, 'ba1')
  const grid = await openScreens(page)
  await (await cell(page, 0, '화면명')).click()
  await page.keyboard.press('ControlOrMeta+Enter')
  const drawer = page.getByRole('region', { name: '항목 상세' })
  await drawer.getByRole('tab', { name: '연결' }).click()

  // The link editor: the types valid for a 화면, the target found by code.
  await drawer.getByLabel('연결 종류').selectOption({ label: '사용 (프로그램)' })
  await drawer.getByLabel('연결할 항목').fill(p1)
  await drawer.getByRole('option', { name: new RegExp(p1) }).click()
  await drawer.getByRole('button', { name: '연결 추가' }).click()
  await expect(drawer.getByRole('list', { name: '이 항목의 연결' })).toContainText(p1)

  await page.goBack()
  await scrollToHeader(page, grid, '사용')
  const chip = (await cell(page, 0, '사용')).getByRole('button', { name: p1 })
  await expect(chip).toBeVisible()

  // The first click picks the cell (to type codes); a chip of the picked cell opens the row's page on 연결, its trace
  // rooted at the chip's item.
  await chip.click()
  await expect(grid).toHaveAttribute('data-active', /^0:link:USES:out$/)
  await chip.click()
  await expect(drawer).toBeVisible()
  await expect(drawer.getByRole('tab', { name: '연결' })).toHaveAttribute('aria-selected', 'true')
  const trace = drawer.getByRole('region', { name: '연결 보기' })
  await expect(trace.locator('.traceroot')).toContainText(p1)
  await expect(trace.getByRole('region', { name: '위로' })).toContainText(s1)
  await expect(trace.getByRole('region', { name: '아래로' })).toContainText(t1)

  // Hop to the table, then back along the trail.
  await trace.getByRole('region', { name: '아래로' }).getByRole('button', { name: `${t1} 연결 테이블`, exact: true }).click()
  await expect(trace.locator('.traceroot')).toContainText(t1)
  const trail = trace.getByRole('navigation', { name: '지나온 항목' })
  await expect(trail).toContainText(p1)
  await expect(trace.getByRole('region', { name: '위로' })).toContainText(p1)
  await trace.getByRole('button', { name: '← 이전' }).click()
  await expect(trace.locator('.traceroot')).toContainText(p1)

  // 열기 opens that item's own page, a 테이블.
  await trace.getByRole('button', { name: `${t1} 열기` }).click()
  await expect(drawer.getByRole('heading', { level: 2 })).toContainText(t1)
  await expect(drawer.getByLabel('테이블 논리명', { exact: true })).toHaveValue('연결 테이블')

  // The tab picked is in the address: a reload, or the address copied, opens it again (16 A).
  await drawer.getByRole('tab', { name: '연결' }).click()
  await expect(page).toHaveURL(new RegExp(`/items/${tid}\\?tab=links$`))
  await page.reload()
  await expect(drawer.getByRole('tab', { name: '연결' })).toHaveAttribute('aria-selected', 'true')
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE_URL })
  await drawer.getByRole('button', { name: '링크 복사' }).click()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(new RegExp(`/items/${tid}\\?tab=links$`))

  // 전체 화면: the same trace on its own page, with the trail, its tab named for it (16 B).
  await drawer.getByRole('region', { name: '연결 보기' }).getByRole('link', { name: '전체 화면' }).click()
  await expect(page).toHaveURL(new RegExp(`/items/${tid}/trace$`))
  const full = page.getByRole('region', { name: '연결 보기' })
  await expect(full.locator('.traceroot')).toContainText(t1)
  await expect(page).toHaveTitle(`연결 보기 ${t1} · 요구사항 관리`)
  await full.getByRole('region', { name: '위로' }).getByRole('button', { name: `${p1} 연결 프로그램`, exact: true }).click()
  await expect(full.locator('.traceroot')).toContainText(p1)
  await expect(full.getByRole('navigation', { name: '지나온 항목' })).toContainText(t1)
})
