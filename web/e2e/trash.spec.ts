import { expect, test, type Locator, type Page } from '@playwright/test'
import { apiAs, loginAs, type ApiClient } from './support'

test.describe.configure({ mode: 'serial' })

let ba1: ApiClient
let projectId: number

test.beforeAll(async () => {
  ba1 = await apiAs('ba1')
  projectId = ((await ba1.get('/api/projects')) as { id: number }[])[0].id
})

const batch = (b: unknown) => ba1.post(`/api/projects/${projectId}/batch`, b) as Promise<{ createdIds: (number | null)[]; rejected: unknown[] }>

/** New 화면 moved to the top in the given order: rows 0, 1, … */
async function topScreens(values: Record<string, unknown>[]): Promise<number[]> {
  const r = await batch({ creates: values.map((v) => ({ type: 'SCREEN', values: v })) })
  expect(r.rejected).toEqual([])
  const ids = r.createdIds as number[]
  await batch({ moves: ids.map((id, i) => ({ itemId: id, afterId: i === 0 ? null : ids[i - 1] })) })
  return ids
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

test('Ctrl+- sends a row to 휴지통; 복원 brings it back at its old position', async ({ page }) => {
  const t = Date.now()
  await topScreens([{ name: `휴지 가 ${t}` }, { name: `휴지 나 ${t}` }, { name: `휴지 다 ${t}` }])
  await loginAs(page, 'ba1')
  await openScreens(page)
  await page.locator('[role=rowheader][data-rh="1"]').click()
  await page.keyboard.press('ControlOrMeta+-')
  await expect(await cell(page, 1, '화면명')).toHaveText(`휴지 다 ${t}`)
  await expect(page.getByText(new RegExp(`휴지 나 ${t}[을를] 휴지통으로 옮겼습니다`))).toBeVisible()

  const toggle = page.getByRole('button', { name: '삭제된 항목', exact: true })
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-pressed', 'true')
  const trash = page.getByRole('table', { name: '휴지통' })
  const row = trash.locator('tbody tr', { hasText: `휴지 나 ${t}` })
  await expect(row).toHaveCount(1)
  await expect(trash.locator('input, textarea, select')).toHaveCount(0)
  await row.getByRole('button', { name: '복원' }).click()
  await expect(row).toHaveCount(0)

  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-pressed', 'false')
  await expect(await cell(page, 0, '화면명')).toHaveText(`휴지 가 ${t}`)
  await expect(await cell(page, 1, '화면명')).toHaveText(`휴지 나 ${t}`)
  await expect(await cell(page, 2, '화면명')).toHaveText(`휴지 다 ${t}`)
})

test('복원 of a row whose code someone reused shows the DUPLICATE_CODE message', async ({ page }) => {
  const code = `TR${Date.now()}`
  const [old] = await topScreens([{ code, name: '먼저 지운 화면' }])
  await batch({ deletes: [old] })
  await topScreens([{ code, name: '같은 코드의 새 화면' }])

  await loginAs(page, 'ba1')
  await openScreens(page)
  await page.getByRole('button', { name: '삭제된 항목', exact: true }).click()
  const row = page.getByRole('table', { name: '휴지통' }).locator('tbody tr', { hasText: code })
  await row.getByRole('button', { name: '복원' }).click()
  await expect(row.getByRole('alert')).toHaveText(`이미 있는 코드입니다: ${code}`)
  await expect(row).toHaveCount(1)
})

test('a deleted item’s page says it is in the 휴지통 and brings it back; a wrong address says there is nothing there', async ({ page }) => {
  const t = Date.now()
  const [id] = await topScreens([{ name: `지운 화면 ${t}` }])
  await batch({ deletes: [id] })
  await loginAs(page, 'ba1')
  await page.goto(`/items/${id}`)
  const detail = page.getByRole('region', { name: '항목 상세' })
  await expect(detail.getByRole('heading', { level: 2 })).toContainText(`지운 화면 ${t}`)
  await expect(detail.getByText('이 화면은 휴지통에 있습니다.', { exact: false })).toBeVisible()
  await expect(detail.getByRole('tab')).toHaveCount(0)
  await expect(detail.getByRole('link', { name: '화면 휴지통 보기' })).toHaveAttribute('href', '/lists/SCREEN?deleted=1')
  await detail.getByRole('button', { name: '되살리기' }).click()
  await expect(detail.getByRole('tab', { name: '정보' })).toBeVisible()
  await expect.poll(async () => ((await ba1.get(`/api/projects/${projectId}/items?type=SCREEN`)) as { items: { id: number }[] }).items.some((i) => i.id === id)).toBe(true)

  for (const wrong of ['/no-such-page', '/items/99999999', '/lists/NOPE']) {
    await page.goto(wrong)
    await expect(page.getByRole('heading', { level: 2, name: '이 주소에는 화면이 없습니다' })).toBeVisible()
    await expect(page).toHaveURL(new RegExp(`${wrong}$`))
    await expect(page).toHaveTitle('없는 화면 · 요구사항 관리')
  }
  await page.getByRole('link', { name: '내 할 일로' }).click()
  await expect(page).toHaveURL(/\/$/)
})
