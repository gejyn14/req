import { expect, test, type Locator, type Page } from '@playwright/test'
import { apiAs, loginAs, showColumn } from './support'

test.describe.configure({ mode: 'serial' })

test.beforeAll(async () => {
  const admin = await apiAs('admin')
  const projectId = ((await admin.get('/api/projects')) as { id: number }[])[0].id
  // in ba1's own 업무, which ba1's lists open on
  const mg = ((await admin.get(`/api/projects/${projectId}/biz`)) as { id: number; code: string }[]).find((b) => b.code === 'MG')!.id
  const r = (await admin.post(`/api/projects/${projectId}/batch`, {
    creates: [{ type: 'BIZ_REQ', values: { name: `너비 요구사항 ${Date.now()}`, biz: mg } }],
  })) as { createdIds: number[]; rejected: unknown[] }
  expect(r.rejected).toEqual([])
  await admin.post(`/api/projects/${projectId}/batch`, { moves: [{ itemId: r.createdIds[0], afterId: null }] })
  // an open comment: the row number is wider with its count, and the grid still keeps its first two columns
  await admin.post(`/api/items/${r.createdIds[0]}/comments`, { field: 'name', body: '너비 확인' })
})

const header = (page: Page, label: string) => page.getByRole('columnheader', { name: label, exact: true })

async function openRequirements(page: Page): Promise<Locator> {
  await page.goto('/lists/BIZ_REQ')
  await expect(page.locator('section.listpage[data-live="true"]')).toBeVisible()
  const grid = page.getByRole('grid', { name: '현업 요구사항' })
  await expect(grid).toBeVisible()
  return grid
}

async function openDrawer(page: Page, grid: Locator): Promise<Locator> {
  await grid.locator('[data-rh="0"]').getByRole('button', { name: '상세 열기' }).click()
  const drawer = page.getByRole('complementary', { name: '항목 상세' })
  await expect(drawer).toBeVisible()
  return drawer
}

/** The grid draws only the columns in view: End on the first row brings the last ones in. */
async function toLastColumn(page: Page, grid: Locator): Promise<void> {
  await grid.locator('[role=gridcell][data-r="0"][data-col="name"]').click()
  await page.keyboard.press('End')
}

const widthOf = async (el: Locator) => (await el.boundingBox())!.width

/** 요구사항ID and 요구사항명 end inside the grid's box. */
async function firstColumnsShown(page: Page, grid: Locator): Promise<void> {
  const box = (await grid.boundingBox())!
  for (const label of ['요구사항ID', '요구사항명']) {
    const h = (await header(page, label).boundingBox())!
    expect(h.x + h.width, label).toBeLessThanOrEqual(box.x + box.width)
  }
}

for (const width of [1280, 1440]) {
  test.describe(`at ${width} px`, () => {
    test.use({ viewport: { width, height: 900 } })

    test('첨부, 댓글 and 영향 start hidden; 댓글 shown from the column menu is still there after a reload', async ({ page }) => {
      await loginAs(page, 'ba1')
      const grid = await openRequirements(page)
      await toLastColumn(page, grid)
      await expect(header(page, 'BA 요구사항')).toHaveCount(1)
      for (const label of ['첨부', '댓글', '영향']) await expect(header(page, label)).toHaveCount(0)

      await showColumn(page, '요구사항명', '댓글')
      await page.reload()
      await toLastColumn(page, await openRequirements(page))
      await expect(header(page, 'BA 요구사항')).toHaveCount(1)
      await expect(header(page, '댓글')).toHaveCount(1)
      for (const label of ['첨부', '영향']) await expect(header(page, label)).toHaveCount(0)
    })

    test('the drawer drags wider and keeps that width after a reload; the grid keeps its first two columns', async ({ page }) => {
      await loginAs(page, 'ba1')
      const grid = await openRequirements(page)
      const drawer = await openDrawer(page, grid)
      const opened = await widthOf(drawer)
      expect(opened).toBeGreaterThan(Math.min(520, width * 0.46))

      const edge = page.getByRole('separator', { name: '상세 너비' })
      const e = (await edge.boundingBox())!
      await page.mouse.move(e.x + e.width / 2, e.y + 200)
      await page.mouse.down()
      await page.mouse.move(e.x - 600, e.y + 200, { steps: 6 })
      await page.mouse.up()
      const dragged = await widthOf(drawer)
      expect(dragged).toBeGreaterThan(opened)
      await firstColumnsShown(page, grid)

      await page.reload()
      const again = await openDrawer(page, await openRequirements(page))
      expect(Math.abs(await widthOf(again) - dragged)).toBeLessThanOrEqual(1)
      await firstColumnsShown(page, grid)

      await page.getByRole('separator', { name: '상세 너비' }).dblclick()
      await expect.poll(() => widthOf(again)).toBeCloseTo(opened, 0)
    })

    test('the drawer\'s edge takes the keyboard: ← and → by 16 px, with Shift by 64, Home back to the default', async ({ page }) => {
      await loginAs(page, 'ba1')
      const grid = await openRequirements(page)
      await expect(grid.locator('[role=rowheader][data-rh="0"] .grncmt')).toHaveText('1')
      const drawer = await openDrawer(page, grid)
      const opened = Math.round(await widthOf(drawer))
      const edge = page.getByRole('separator', { name: '상세 너비' })
      await edge.focus()
      await expect(edge).toHaveAttribute('aria-orientation', 'vertical')
      await expect(edge).toHaveAttribute('aria-valuenow', String(opened))
      await expect(edge).toHaveAttribute('aria-valuemin', '420')

      // Narrower first: at 1280 px beside the 240px menu the drawer opens near its widest.
      await page.keyboard.press('Shift+ArrowRight')
      await expect.poll(() => widthOf(drawer)).toBeCloseTo(opened - 64, 0)
      await page.keyboard.press('ArrowLeft')
      await expect.poll(() => widthOf(drawer)).toBeCloseTo(opened - 48, 0)
      await expect(edge).toHaveAttribute('aria-valuenow', String(opened - 48))
      for (let i = 0; i < 12; i++) await page.keyboard.press('Shift+ArrowLeft')
      const most = Number(await edge.getAttribute('aria-valuemax'))
      await expect.poll(() => widthOf(drawer)).toBeCloseTo(most, 0)
      await firstColumnsShown(page, grid)
      await page.keyboard.press('Home')
      await expect.poll(() => widthOf(drawer)).toBeCloseTo(opened, 0)
      await expect(edge).toHaveAttribute('aria-valuenow', String(opened))
    })
  })
}

test.describe('at 1440 px with the 댓글 panel open', () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  test('the drawer gives way, so the grid keeps its first two columns', async ({ page }) => {
    await loginAs(page, 'ba1')
    const grid = await openRequirements(page)
    const drawer = await openDrawer(page, grid)
    const alone = await widthOf(drawer)
    await page.getByRole('button', { name: '댓글', exact: true }).click()
    await expect(page.getByRole('complementary', { name: '댓글' })).toBeVisible()
    await expect.poll(() => widthOf(drawer)).toBeLessThan(alone)
    await firstColumnsShown(page, grid)
  })
})

/** How many lines the element's text takes. */
const lines = (el: Locator) => el.evaluate((e) => {
  const r = document.createRange()
  r.selectNodeContents(e)
  return new Set([...r.getClientRects()].map((x) => Math.round(x.top))).size
})

// F16: the title and 건수 never break, and the toolbar wraps instead of running past the edge, with two condition chips,
// from 1024 px up (Windows at 125%), with the drawer open, and with glyphs wider than this machine's (as Malgun Gothic).
async function headHolds(page: Page, what: string): Promise<void> {
  const head = page.locator('header.listhead')
  await expect(head.getByRole('button', { name: /조건 지우기$/ })).toHaveCount(2)
  expect(await lines(head.locator('h2')), `${what} title`).toBe(1)
  expect(await lines(head.getByLabel('건수')), `${what} 건수`).toBe(1)
  const edge = await page.evaluate(() => document.documentElement.clientWidth)
  for (const el of await head.locator(':scope > *').all()) {
    const box = await el.boundingBox()
    if (box) expect(box.x + box.width, `${what}: ${await el.textContent()}`).toBeLessThanOrEqual(edge + 0.5)
  }
  await expect(head.getByRole('button', { name: '파일', exact: true })).toBeInViewport({ ratio: 1 })
  await expect(head.getByRole('button', { name: '링크 복사' })).toBeInViewport({ ratio: 1 })
}

const WIDE_GLYPHS = 'body, body * { letter-spacing: 0.1em !important; }'

for (const width of [1024, 1100, 1280, 1440]) {
  test(`at ${width} px with two condition chips, the title and 건수 keep one line and the toolbar stays inside`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await loginAs(page, 'ba1')
    const shot = (name: string) => page.screenshot({
      path: process.env.SHOTS_DIR ? `${process.env.SHOTS_DIR}/f16-${name}-${width}.png` : test.info().outputPath(`f16-${name}-${width}.png`),
    })
    for (const type of ['BIZ_REQ', 'SCREEN', 'PROGRAM']) {
      await page.goto(`/lists/${type}?status=${encodeURIComponent('작성중')}&biz=all`)
      await expect(page.locator('section.listpage[data-live="true"]')).toBeVisible()
      await headHolds(page, type)
    }
    await page.goto(`/lists/BIZ_REQ?status=${encodeURIComponent('작성중')}&biz=all`)
    await expect(page.locator('section.listpage[data-live="true"]')).toBeVisible()
    await shot('list')
    await page.addStyleTag({ content: WIDE_GLYPHS })
    await headHolds(page, 'BIZ_REQ, wide glyphs')
    const drawer = await openDrawer(page, page.getByRole('grid', { name: '현업 요구사항' }))
    await headHolds(page, 'BIZ_REQ, wide glyphs, drawer open')
    expect(await lines(drawer.locator('header.dhead .dname')), 'drawer title').toBeLessThanOrEqual(2)
    await expect(drawer.getByRole('button', { name: '링크 복사' })).toBeInViewport({ ratio: 1 })
    await shot('wide-drawer')
  })
}
