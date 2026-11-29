import { expect, test, type Locator, type Page } from '@playwright/test'
import { apiAs, ensureTwoSystems, loginAs, type ApiClient } from './support'

test.describe.configure({ mode: 'serial' })

let ba1: ApiClient
let biz1: ApiClient
let projectId: number
let mgId: number

test.beforeAll(async () => {
  ba1 = await apiAs('ba1')
  biz1 = await apiAs('biz1')
  projectId = ((await ba1.get('/api/projects')) as { id: number }[])[0].id
  await ensureTwoSystems(projectId)
  mgId = ((await ba1.get(`/api/projects/${projectId}/biz`)) as { id: number; code: string }[]).find((b) => b.code === 'MG')!.id
})

const batch = (api: ApiClient, b: unknown) =>
  api.post(`/api/projects/${projectId}/batch`, b) as Promise<{ createdIds: (number | null)[]; rejected: unknown[] }>

/** A new item made by `api`'s user in 업무 MG, moved to the top of its list; then renamed, so its 이력 has a value change. */
async function topItem(api: ApiClient, type: string, name: string): Promise<number> {
  const content = type.endsWith('_REQ') ? { 'fields.content': `${name}의 내용` } : {}
  const r = await batch(api, { creates: [{ type, values: { name: `${name} 처음`, biz: mgId, ...content } }] })
  expect(r.rejected).toEqual([])
  const id = r.createdIds[0]!
  const renamed = await batch(api, { moves: [{ itemId: id, afterId: null }], edits: [{ itemId: id, field: 'name', value: name }] })
  expect(renamed.rejected).toEqual([])
  return id
}

async function openList(page: Page, type: string, label: string): Promise<Locator> {
  await page.goto(`/lists/${type}`)
  await expect(page.locator('section.listpage[data-live="true"]')).toBeVisible()
  const grid = page.getByRole('grid', { name: label })
  await expect(grid).toBeVisible()
  return grid
}

/** The name cell of the row whose name is `name`. */
const nameCell = (grid: Locator, name: string) => grid.locator('[role=gridcell][data-col="name"]', { hasText: new RegExp(`^${name}$`) })

/** Selects the row by its row number, as Ctrl+- wants (from a cell it is the browser's zoom). */
async function pickRow(grid: Locator, name: string): Promise<void> {
  const r = await nameCell(grid, name).getAttribute('data-r')
  await grid.locator(`[role=rowheader][data-rh="${r}"]`).click()
}

/** The row's 상세: the drawer beside the list, or the item's page for a type with a document. */
async function openDrawer(page: Page, grid: Locator, name: string): Promise<Locator> {
  await nameCell(grid, name).click()
  await page.keyboard.press('ControlOrMeta+Enter')
  const drawer = page.getByLabel('항목 상세')
  await expect(drawer.getByRole('tab', { name: '정보' })).toHaveAttribute('aria-selected', 'true')
  return drawer
}

/** The labels of 정보's controls that take a change. */
function changeable(drawer: Locator): Promise<string[]> {
  return drawer.getByRole('form', { name: '정보' }).locator('input:not([readonly]), textarea:not([readonly]), select').evaluateAll((els) =>
    els.map((el) => el.getAttribute('aria-label') ?? el.closest('fieldset')?.getAttribute('aria-label') ?? '?'))
}

async function tab(drawer: Locator, name: string): Promise<void> {
  await drawer.getByRole('tab', { name }).click()
  await expect(drawer.getByRole('tab', { name })).toHaveAttribute('aria-selected', 'true')
}

async function deletedIds(type: string): Promise<number[]> {
  const p = (await ba1.get(`/api/projects/${projectId}/items?type=${type}&deleted=true`)) as { items: { id: number }[] }
  return p.items.map((i) => i.id)
}

test('a VIEWER reads a 화면 on its page with nothing to change, and Mod+- in the list deletes nothing', async ({ page }) => {
  const name = `조회 권한 ${Date.now()}`
  const id = await topItem(ba1, 'SCREEN', name)
  await ba1.post(`/api/items/${id}/comments`, { field: null, body: '확인 부탁드립니다' })
  await loginAs(page, 'viewer1')
  const grid = await openList(page, 'SCREEN', '화면')
  const drawer = await openDrawer(page, grid, name)

  await expect(drawer.getByLabel('화면명', { exact: true })).toHaveValue(name)
  expect(await changeable(drawer)).toEqual([])

  await tab(drawer, '연결')
  await expect(drawer.getByRole('button', { name: '연결 추가' })).toHaveCount(0)
  await expect(drawer.getByRole('combobox', { name: '연결할 항목' })).toHaveCount(0)

  await tab(drawer, '댓글')
  await expect(drawer.getByText('확인 부탁드립니다')).toBeVisible()
  await expect(drawer.getByRole('button', { name: '해결' })).toHaveCount(0)

  await tab(drawer, '첨부')
  await expect(drawer.getByText('첨부 파일이 없습니다.')).toBeVisible()
  await expect(drawer.getByText(/파일을 끌어다 놓거나/)).toHaveCount(0)

  await tab(drawer, '이력')
  await expect(drawer.getByRole('table', { name: '변경 이력' }).getByRole('cell', { name: name, exact: true })).toBeVisible()
  await expect(drawer.getByRole('button', { name: '되돌리기' })).toHaveCount(0)

  await page.goBack()
  await pickRow(grid, name)
  await page.keyboard.press('ControlOrMeta+-')
  await expect(page.getByText('삭제할 권한이 없는 1행은 건너뛰었습니다')).toBeVisible()
  await expect(nameCell(grid, name)).toBeVisible()
  expect(await deletedIds('SCREEN')).not.toContain(id)
})

test('a BA triages a 현업 요구사항 someone else wrote, and changes nothing it says', async ({ page }) => {
  const name = `현업 작성 ${Date.now()}`
  const id = await topItem(biz1, 'BIZ_REQ', name)
  await biz1.post(`/api/items/${id}/flow`, { action: 'SUBMIT', seenStatus: '작성중' })
  await loginAs(page, 'ba1')
  const grid = await openList(page, 'BIZ_REQ', '현업 요구사항')
  const drawer = await openDrawer(page, grid, name)

  await expect(drawer.getByLabel('요구사항명', { exact: true })).toHaveValue(name)
  await expect(drawer.getByLabel('요구사항명', { exact: true })).not.toBeEditable()
  expect(await changeable(drawer)).toEqual(['업무', '현행 시스템', '담당자'])
  const strip = drawer.getByRole('region', { name: '진행' })
  await strip.getByRole('button', { name: '분석 시작', exact: true }).click()
  await expect(strip.getByLabel('상태')).toHaveText('분석중')
  await strip.getByRole('button', { name: '반려', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '반려' })
  await dialog.getByLabel('반려 사유').fill('범위 밖입니다')
  await dialog.getByRole('button', { name: '반려' }).click()
  await expect(dialog).toHaveCount(0)
  await expect.poll(async () => ((await ba1.get(`/api/items/${id}`)) as { status: string }).status).toBe('반려')

  await tab(drawer, '댓글')
  await expect(drawer.getByText('반려: 범위 밖입니다')).toBeVisible()

  await tab(drawer, '첨부')
  await expect(drawer.getByText('첨부 파일이 없습니다.')).toBeVisible()
  await expect(drawer.getByText(/파일을 끌어다 놓거나/)).toHaveCount(0)

  await tab(drawer, '이력')
  const history = drawer.getByRole('table', { name: '변경 이력' })
  await expect(history.locator('tbody td:nth-child(3)', { hasText: /^반려$/ })).toHaveCount(1)
  await expect(history.locator('tbody td:nth-child(6)', { hasText: /^반려$/ })).toHaveCount(1)
  await expect(history.locator('tbody td:nth-child(4)', { hasText: /^요구사항명$/ })).toHaveCount(1)
  await expect(history.getByRole('button', { name: '되돌리기' })).toHaveCount(0)

  await drawer.getByRole('button', { name: '닫기' }).click()
  await pickRow(grid, name)
  await page.keyboard.press('ControlOrMeta+-')
  await expect(page.getByText('삭제할 권한이 없는 1행은 건너뛰었습니다')).toBeVisible()
  await expect(nameCell(grid, name)).toBeVisible()
  expect(await deletedIds('BIZ_REQ')).not.toContain(id)
})
