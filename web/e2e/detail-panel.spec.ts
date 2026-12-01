import { expect, test, type Locator, type Page } from '@playwright/test'
import { apiAs, loginAs, type ApiClient } from './support'

test.describe.configure({ mode: 'serial' })

interface Item {
  id: number
  code: string
  name: string | null
  parentId: number | null
}

let ba1: ApiClient
let projectId: number

test.beforeAll(async () => {
  ba1 = await apiAs('ba1')
  projectId = ((await ba1.get('/api/projects')) as { id: number }[])[0].id
})

const batch = (b: unknown) => ba1.post(`/api/projects/${projectId}/batch`, b) as Promise<{ createdIds: (number | null)[]; rejected: unknown[] }>

/** A new 화면 moved to the top of the list: row 0. */
async function topScreen(values: Record<string, unknown>): Promise<number> {
  const r = await batch({ creates: [{ type: 'SCREEN', values }] })
  expect(r.rejected).toEqual([])
  const id = r.createdIds[0]!
  await batch({ moves: [{ itemId: id, afterId: null }] })
  return id
}

async function openList(page: Page, type: string, label: string): Promise<Locator> {
  await page.goto(`/lists/${type}`)
  await expect(page.locator('section.listpage[data-live="true"]')).toBeVisible()
  const grid = page.getByRole('grid', { name: label })
  await expect(grid).toBeVisible()
  return grid
}

async function cell(scope: Page | Locator, row: number, label: string): Promise<Locator> {
  const key = await scope.getByRole('columnheader', { name: label, exact: true }).first().getAttribute('data-col')
  return scope.locator(`[role=gridcell][data-r="${row}"][data-col="${key}"]`).first()
}

test('정보 edits in the drawer go through the list store into the grid', async ({ page }) => {
  const code = `DE${Date.now()}`
  const r = await batch({ creates: [{ type: 'ENTITY', values: { code, name: '상세 엔터티' } }] })
  expect(r.rejected).toEqual([])
  const id = r.createdIds[0]!
  await batch({ moves: [{ itemId: id, afterId: null }] })
  await loginAs(page, 'ba1')
  const grid = await openList(page, 'ENTITY', '엔터티')

  await grid.locator('[role=gridcell][data-r="0"][data-col="name"]').click()
  await page.keyboard.press('ControlOrMeta+Enter')
  const drawer = page.getByRole('complementary', { name: '항목 상세' })
  await expect(drawer.getByRole('heading', { level: 3 })).toContainText(code)
  await expect(drawer.getByRole('tab', { name: '정보' })).toHaveAttribute('aria-selected', 'true')
  await expect(drawer.getByRole('button', { name: '새 창' })).toHaveCount(0)

  // 정보: the same applyBatch path as the grid, so the grid's cell shows the new name at once.
  const name = drawer.getByLabel('엔터티명', { exact: true })
  await expect(name).toHaveValue('상세 엔터티')
  await name.fill('바뀐 상세 엔터티')
  await name.press('Enter')
  await expect(grid.locator('[role=gridcell][data-r="0"][data-col="name"]')).toHaveText('바뀐 상세 엔터티')
  await expect.poll(async () => ((await ba1.get(`/api/items/${id}`)) as Item).name).toBe('바뀐 상세 엔터티')

  // The arrow beside 크게 보기: the item's page in a new tab.
  const opened = page.context().waitForEvent('page')
  await drawer.getByRole('button', { name: '새 탭으로 열기' }).click()
  const tab = await opened
  await expect(tab).toHaveURL(new RegExp(`/items/${id}$`))
  await expect(tab.getByRole('region', { name: '항목 상세' }).getByRole('heading', { level: 2 })).toContainText(code)
  await tab.close()

  // 크게 보기: the item's page, in this window; back returns to the list with the drawer gone.
  await drawer.getByRole('link', { name: '크게 보기' }).click()
  await expect(page).toHaveURL(new RegExp(`/items/${id}$`))
  await expect(page.getByRole('region', { name: '항목 상세' }).getByRole('heading', { level: 2 })).toContainText(code)
  await page.goBack()
  await expect(grid.locator('[role=gridcell][data-r="0"][data-col="name"]')).toHaveText('바뀐 상세 엔터티')
})

test('a 화면 row opens the 화면\'s page, with no 그림 among its tabs; 하위 항목 adds a 화면 IO 항목 the flat list shows under its parent', async ({ page }) => {
  const code = `DP${Date.now()}`
  const id = await topScreen({ code, name: '상세 화면' })
  await loginAs(page, 'ba1')
  const grid = await openList(page, 'SCREEN', '화면')

  await (await cell(grid, 0, '화면명')).click()
  await page.keyboard.press('ControlOrMeta+Enter')
  await expect(page).toHaveURL(new RegExp(`/items/${id}$`))
  const drawer = page.getByRole('region', { name: '항목 상세' })
  await expect(drawer.getByRole('heading', { level: 2 })).toContainText(code)
  await expect(drawer.getByRole('tab', { name: '정보' })).toHaveAttribute('aria-selected', 'true')
  await expect(drawer.getByRole('tab', { name: '그림' })).toHaveCount(0)

  const name = drawer.getByLabel('화면명', { exact: true })
  await expect(name).toHaveValue('상세 화면')
  await name.fill('바뀐 상세 화면')
  await name.press('Enter')
  await expect.poll(async () => ((await ba1.get(`/api/items/${id}`)) as Item).name).toBe('바뀐 상세 화면')

  // 하위 항목: a nested grid over this 화면's IO rows.
  await drawer.getByRole('tab', { name: '하위 항목' }).click()
  const child = drawer.getByRole('grid', { name: '화면 IO 항목' })
  await expect(child).toBeVisible()
  await drawer.getByRole('button', { name: '행 추가' }).click()
  await page.keyboard.type('ACCT_NO')
  await page.keyboard.press('Tab')
  await page.keyboard.type('계좌번호')
  await page.keyboard.press('Enter')
  await expect(await cell(child, 0, '항목ID')).toHaveText('ACCT_NO')
  await expect.poll(async () => {
    const list = (await ba1.get(`/api/projects/${projectId}/items?type=SCREEN_IO&parent=${id}`)) as { items: Item[] }
    return list.items.map((i) => `${i.code}/${i.name}`)
  }).toEqual(['ACCT_NO/계좌번호'])

  // The flat 화면 IO 항목 list shows the row with its parent's code.
  const flat = await openList(page, 'SCREEN_IO', '화면 IO 항목')
  const parentKey = await page.getByRole('columnheader', { name: '화면ID', exact: true }).getAttribute('data-col')
  const row = flat.locator('[role=row]').filter({ has: page.locator(`[data-col="${parentKey}"]`, { hasText: code }) })
  await expect(row.locator('[data-col=code]')).toHaveText('ACCT_NO')
})

test('a mouse opens 상세: a double-click on the row number, or the ↗ beside it', async ({ page }) => {
  const code = `DM${Date.now()}`
  await topScreen({ code, name: '마우스 화면' })
  await loginAs(page, 'ba1')
  const grid = await openList(page, 'SCREEN', '화면')
  const detail = page.getByRole('region', { name: '항목 상세' })

  await grid.locator('[data-rh="0"]').dblclick()
  await expect(detail.getByRole('heading', { level: 2 })).toContainText(code)
  await page.goBack()
  await expect(detail).toHaveCount(0)

  await grid.locator('[data-rh="0"]').hover()
  await grid.locator('[data-rh="0"]').getByRole('button', { name: '상세 열기' }).click()
  await expect(detail.getByRole('heading', { level: 2 })).toContainText(code)
})

test('back from a 화면\'s page returns to the list with the same filter, sort, scroll and row; an 엔터티 row still opens the drawer', async ({ page }) => {
  const t = Date.now()
  const r = await batch({ creates: Array.from({ length: 60 }, (_, i) => ({ type: 'SCREEN', values: { code: `BK${t}-${String(i).padStart(2, '0')}`, name: `되돌아오기 ${t} ${i}` } })) })
  expect(r.rejected).toEqual([])
  await loginAs(page, 'ba1')
  const grid = await openList(page, 'SCREEN', '화면')
  // a filter from the 화면명 column's menu and a sort by 화면명, descending: the list's view keeps both
  const header = (label: string) => page.getByRole('columnheader', { name: label, exact: true })
  await header('화면명').hover()
  await page.getByRole('button', { name: '화면명 열 메뉴' }).click()
  await page.getByRole('menu', { name: '화면명 열' }).getByRole('menuitem', { name: '필터…' }).click()
  await page.getByRole('combobox', { name: '조건' }).selectOption('contains')
  await page.getByRole('textbox', { name: '값' }).fill(`되돌아오기 ${t}`)
  await page.getByRole('button', { name: '적용' }).click()
  await expect(page.getByLabel('건수')).toContainText(/필터 60건 \(전체 /)
  await header('화면명').click()
  await header('화면명').click()
  await expect(header('화면명')).toHaveAttribute('aria-sort', 'descending')

  // a row well down the list
  await grid.evaluate((el) => { el.scrollTop = 900 })
  const target = grid.locator('[role=gridcell][data-r="34"][data-col="name"]')
  await expect(target).toBeVisible()
  const picked = (await target.textContent())!
  await target.click()
  const active = await grid.getAttribute('data-active')
  expect(active).toBe('34:name')
  const top = await grid.evaluate((el) => el.scrollTop)
  expect(top).toBeGreaterThan(500)
  await page.keyboard.press('ControlOrMeta+Enter')
  await expect(page).toHaveURL(/\/items\/\d+$/)
  const detail = page.getByRole('region', { name: '항목 상세' })
  await expect(detail.locator('.dname')).toHaveText(picked)
  await expect(detail.getByRole('tab', { name: '하위 항목' })).toBeVisible()

  await page.goBack()
  await expect(grid).toHaveAttribute('data-active', '34:name')
  await expect.poll(() => grid.evaluate((el) => el.scrollTop)).toBe(top)
  await expect(target).toHaveText(picked)
  await expect(page.getByLabel('건수')).toContainText(/필터 60건 \(전체 /)
  await expect(header('화면명')).toHaveAttribute('aria-sort', 'descending')

  const entities = await openList(page, 'ENTITY', '엔터티')
  await entities.locator('[role=gridcell][data-r="0"][data-col="name"]').click()
  await page.keyboard.press('ControlOrMeta+Enter')
  await expect(page.getByRole('complementary', { name: '항목 상세' })).toBeVisible()
  await expect(page).toHaveURL(/\/lists\/ENTITY$/)
})

test('현업 요구사항 keeps its sort, scroll and row when 엔터티 opens from the sidebar and it opens again', async ({ page }) => {
  const admin = await apiAs('admin')
  const t = Date.now()
  // in ba1's own 업무, which ba1's lists open on (4b13a26)
  const mg = ((await admin.get(`/api/projects/${projectId}/biz`)) as { id: number; code: string }[]).find((b) => b.code === 'MG')!.id
  const made = (await admin.post(`/api/projects/${projectId}/batch`, {
    creates: Array.from({ length: 60 }, (_, i) => ({ type: 'BIZ_REQ', values: { name: `사이드바 ${t} ${String(i).padStart(2, '0')}`, biz: mg } })),
  })) as { rejected: unknown[] }
  expect(made.rejected).toEqual([])
  await loginAs(page, 'ba1')
  const grid = await openList(page, 'BIZ_REQ', '현업 요구사항')
  const name = page.getByRole('columnheader', { name: '요구사항명', exact: true })
  await name.click()
  await name.click()
  await expect(name).toHaveAttribute('aria-sort', 'descending')
  await grid.evaluate((el) => { el.scrollTop = 900 })
  const target = grid.locator('[role=gridcell][data-r="34"][data-col="name"]')
  await expect(target).toBeVisible()
  const picked = (await target.textContent())!
  await target.click()
  await expect(grid).toHaveAttribute('data-active', '34:name')
  const top = await grid.evaluate((el) => el.scrollTop)
  expect(top).toBeGreaterThan(500)

  const side = page.getByRole('navigation', { name: '목록' })
  await side.getByRole('link', { name: '엔터티', exact: true }).click()
  await expect(page.getByRole('grid', { name: '엔터티' })).toBeVisible()
  await side.getByRole('link', { name: '현업 요구사항', exact: true }).click()
  await expect(page).toHaveURL(/\/lists\/BIZ_REQ$/)
  await expect(grid).toHaveAttribute('data-active', '34:name')
  await expect.poll(() => grid.evaluate((el) => el.scrollTop)).toBe(top)
  await expect(target).toHaveText(picked)
  await expect(name).toHaveAttribute('aria-sort', 'descending')
})

test('Mod+Shift+Enter opens the item page, which edits the item alone and follows other users live', async ({ page, context }) => {
  const code = `IP${Date.now()}`
  const id = await topScreen({ code, name: '창 화면' })
  await loginAs(page, 'ba1')
  const grid = await openList(page, 'SCREEN', '화면')
  await (await cell(grid, 0, '화면명')).click()
  const opened = context.waitForEvent('page')
  await page.keyboard.press('ControlOrMeta+Shift+Enter')
  const win = await opened
  await expect(win).toHaveURL(new RegExp(`/items/${id}$`))
  const panel = win.getByRole('main').getByRole('region', { name: '항목 상세' })
  await expect(panel.getByRole('heading', { level: 2 })).toContainText(code)

  // Someone else's edit reaches the page without a reload.
  await batch({ edits: [{ itemId: id, field: 'name', value: '다른 사람이 바꿈' }] })
  await expect(panel.getByLabel('화면명', { exact: true })).toHaveValue('다른 사람이 바꿈')
  await win.close()
})
