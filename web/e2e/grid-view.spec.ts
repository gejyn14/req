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

const batch = (b: unknown) => ba1.post(`/api/projects/${projectId}/batch`, b) as Promise<{ createdIds: (number | null)[]; rejected: unknown[] }>

async function openScreens(page: Page): Promise<Locator> {
  await page.goto('/lists/SCREEN')
  await expect(page.locator('section.listpage[data-live="true"]')).toBeVisible()
  const grid = page.getByRole('grid', { name: '화면' })
  await expect(grid).toBeVisible()
  return grid
}

const header = (page: Page, label: string) => page.getByRole('columnheader', { name: label, exact: true })

/** The 화면명 of the drawn rows, group headers as `[label count]`. */
const drawnNames = (grid: Locator) => grid.locator('[role=row]').evaluateAll((rows) => rows.slice(1).map((r) =>
  r.classList.contains('ggroup') ? `[${r.textContent}]` : r.querySelector('[data-col=name]')?.textContent ?? ''))

async function openMenu(page: Page, label: string): Promise<Locator> {
  await header(page, label).hover()
  await page.getByRole('button', { name: `${label} 열 메뉴` }).click()
  const menu = page.getByRole('menu', { name: `${label} 열` })
  await expect(menu).toBeVisible()
  return menu
}

test('header sorts, the column menu filters and groups, and a saved view brings it all back', async ({ page }) => {
  const tag = `보${Date.now()}`
  const r = await batch({ creates: ['다', '가', '나10', '나9'].map((n) => ({ type: 'SCREEN', values: { name: `${tag} ${n}` } })) })
  expect(r.rejected).toEqual([])
  await batch({ creates: [{ type: 'SCREEN', values: { name: `다른 화면 ${Date.now()}` } }] }) // one the filter leaves out, on a fresh database too
  const ids = r.createdIds as number[]
  await batch({ edits: [{ itemId: ids[1], field: 'status', value: '검토중' }] })
  await loginAs(page, 'ba1')
  const grid = await openScreens(page)

  // 필터: 화면명 contains the tag.
  const menu = await openMenu(page, '화면명')
  await menu.getByRole('menuitem', { name: '필터…' }).click()
  await page.getByRole('combobox', { name: '조건' }).selectOption('contains')
  await page.getByRole('textbox', { name: '값' }).fill(tag.toUpperCase())
  await page.getByRole('button', { name: '적용' }).click()
  await expect(page.getByLabel('건수')).toContainText(/ 4건 \(전체 /)
  await expect(header(page, '화면명').locator('.ghfilter')).toHaveCount(1)

  // A click sorts ascending (Korean order, numbers in text as numbers), a second click descending.
  await header(page, '화면명').click()
  await expect(header(page, '화면명')).toHaveAttribute('aria-sort', 'ascending')
  await expect.poll(() => drawnNames(grid)).toEqual([`${tag} 가`, `${tag} 나9`, `${tag} 나10`, `${tag} 다`])
  await header(page, '화면명').click()
  await expect(header(page, '화면명')).toHaveAttribute('aria-sort', 'descending')
  await expect.poll(() => drawnNames(grid)).toEqual([`${tag} 다`, `${tag} 나10`, `${tag} 나9`, `${tag} 가`])
  // Sorted, rows have no place to be dragged to.
  await expect(grid).not.toHaveAttribute('data-movable', 'true')

  // 그룹 by 상태: headers with counts; keys pass them by.
  await (await openMenu(page, '상태')).getByRole('menuitem', { name: '이 열로 그룹' }).click()
  await expect.poll(() => drawnNames(grid)).toEqual([
    '[작성중3건]', `${tag} 다`, `${tag} 나10`, `${tag} 나9`, '[검토중1건]', `${tag} 가`,
  ])
  await grid.locator('[role=gridcell][data-r="2"][data-col="name"]').click()
  await page.keyboard.press('ArrowDown')
  await expect(grid).toHaveAttribute('data-active', '3:name')

  // 숨기기, then a saved view of all of it.
  await (await openMenu(page, '현행 시스템')).getByRole('menuitem', { name: '숨기기' }).click()
  await expect(header(page, '현행 시스템')).toHaveCount(0)
  await page.getByRole('button', { name: '기본 뷰' }).click()
  await page.getByRole('menuitem', { name: '새 뷰 만들기' }).click()
  await page.getByRole('textbox', { name: '뷰 이름' }).fill(`${tag} 보기`)
  await page.getByRole('button', { name: '만들기' }).click()
  await expect(page.getByRole('button', { name: `${tag} 보기` })).toBeVisible()
  const viewId = ((await ba1.get(`/api/projects/${projectId}/views?type=SCREEN`)) as { id: number; name: string }[]).find((v) => v.name === `${tag} 보기`)!.id

  // 기본 뷰 shows every row again; picking the saved view, after a reload, brings the filter, sort and groups back.
  await page.getByRole('button', { name: `${tag} 보기` }).click()
  await page.getByRole('menuitemradio', { name: '기본 뷰' }).click()
  await expect(page.getByLabel('건수')).not.toContainText('/')
  await expect(header(page, '현행 시스템')).toHaveCount(1)
  await page.reload()
  await page.getByRole('button', { name: '기본 뷰' }).click()
  await page.getByRole('menuitemradio', { name: `${tag} 보기` }).click()
  await expect.poll(() => drawnNames(grid)).toEqual([
    '[작성중3건]', `${tag} 다`, `${tag} 나10`, `${tag} 나9`, '[검토중1건]', `${tag} 가`,
  ])
  await expect(header(page, '현행 시스템')).toHaveCount(0)

  await ba1.del(`/api/views/${viewId}`)
})

test('행 추가 under a filter and a sort: the new row stays under the cursor and takes what is typed', async ({ page }) => {
  const tag = `추${Date.now()}`
  const typed = `새행${Date.now()}` // fails the filter on the tag
  const r = await batch({ creates: ['가', '나'].map((n) => ({ type: 'SCREEN', values: { name: `${tag} ${n}` } })) })
  expect(r.rejected).toEqual([])
  await loginAs(page, 'ba1')
  const grid = await openScreens(page)
  await (await openMenu(page, '화면명')).getByRole('menuitem', { name: '필터…' }).click()
  await page.getByRole('textbox', { name: '값' }).fill(tag)
  await page.getByRole('button', { name: '적용' }).click()
  await header(page, '화면명').click()
  await header(page, '화면명').click() // descending
  await expect.poll(() => drawnNames(grid)).toEqual([`${tag} 나`, `${tag} 가`])

  await grid.locator('[role=gridcell][data-r="0"][data-col="name"]').click()
  await page.getByRole('button', { name: '행 추가' }).click()
  await expect(grid).toHaveAttribute('data-active', '1:name')
  await page.keyboard.type(typed)
  await page.keyboard.press('Enter')
  await expect.poll(() => drawnNames(grid)).toEqual([`${tag} 나`, typed, `${tag} 가`])
  const items = async () => ((await ba1.get(`/api/projects/${projectId}/items?type=SCREEN`)) as { items: { id: number; name: string | null }[] }).items
  await expect.poll(async () => (await items()).filter((i) => i.name === typed).length).toBe(1)
  expect((await items()).filter((i) => i.name?.startsWith(tag)).map((i) => i.name).sort()).toEqual([`${tag} 가`, `${tag} 나`])

  // Another sort lets the pin go: the new row fails the filter and leaves the view.
  await header(page, '화면명').click()
  await expect.poll(() => drawnNames(grid)).toEqual([`${tag} 가`, `${tag} 나`])
})

test('dragging a header edge resizes the column; dragging the header moves it', async ({ page }) => {
  await loginAs(page, 'ba1')
  await openScreens(page)
  const before = await header(page, '화면명').boundingBox()
  const edge = header(page, '화면명').locator('.ghresize')
  const e = (await edge.boundingBox())!
  await page.mouse.move(e.x + e.width / 2, e.y + e.height / 2)
  await page.mouse.down()
  await page.mouse.move(e.x + e.width / 2 + 60, e.y + e.height / 2, { steps: 4 })
  await page.mouse.up()
  await expect.poll(async () => Math.round((await header(page, '화면명').boundingBox())!.width)).toBe(Math.round(before!.width + 60))
  // A resize is not a sort.
  await expect(header(page, '화면명')).not.toHaveAttribute('aria-sort', /.+/)

  const order = () => page.locator('.ghead [role=columnheader]').evaluateAll((hs) => hs.map((h) => h.getAttribute('data-col')))
  expect((await order()).slice(0, 6)).toEqual(['rowNum', 'code', 'name', 'biz', 'system', 'originLabel'])
  const from = (await header(page, '담당자').boundingBox())!
  const to = (await header(page, '업무').boundingBox())!
  await page.mouse.move(from.x + 20, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(to.x + 10, to.y + to.height / 2, { steps: 6 })
  await expect(page.locator('.ghdrop')).toBeVisible()
  await page.mouse.up()
  await expect.poll(async () => (await order()).slice(0, 6)).toEqual(['rowNum', 'code', 'name', 'owner', 'biz', 'system'])
  await expect(header(page, '담당자')).not.toHaveAttribute('aria-sort', /.+/)
})
