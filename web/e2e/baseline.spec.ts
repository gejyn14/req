import { expect, test, type Locator, type Page } from '@playwright/test'
import { apiAs, loginAs, type ApiClient } from './support'

test.describe.configure({ mode: 'serial' })

interface Baseline {
  id: number
  name: string
}

let admin: ApiClient
let ba1: ApiClient
let projectId: number

test.beforeAll(async () => {
  admin = await apiAs('admin')
  ba1 = await apiAs('ba1')
  projectId = ((await admin.get('/api/projects')) as { id: number }[])[0].id
  // The page offers 현행 기준선 only to a project without one.
  for (const b of (await admin.get(`/api/projects/${projectId}/baselines`)) as Baseline[]) {
    await admin.del(`/api/projects/${projectId}/baselines/${b.id}`)
  }
})

const batch = (b: unknown) => ba1.post(`/api/projects/${projectId}/batch`, b) as Promise<{ createdIds: (number | null)[]; rejected: unknown[] }>

async function cell(scope: Page | Locator, row: number, label: string): Promise<Locator> {
  const key = await scope.getByRole('columnheader', { name: label, exact: true }).first().getAttribute('data-col')
  return scope.locator(`[role=gridcell][data-r="${row}"][data-col="${key}"]`).first()
}

test('admin takes 현행 기준선; after ba1 renames a 화면, the baseline\'s 화면 list and 기준선 비교 still show the old name; admin deletes it', async ({ page }, info) => {
  const code = `BL${Date.now()}`
  const r = await batch({ creates: [{ type: 'SCREEN', values: { code, name: '기준 화면' } }] })
  expect(r.rejected).toEqual([])
  const id = r.createdIds[0]!
  await batch({ moves: [{ itemId: id, afterId: null }] })

  // 1. admin takes 현행 기준선, the name the page offers for the first one.
  await loginAs(page, 'admin')
  await page.getByRole('navigation', { name: '목록' }).getByRole('link', { name: '기준선', exact: true }).click()
  await expect(page).toHaveURL(/\/baselines$/)
  await expect(page.getByText('아직 기준선이 없습니다.')).toBeVisible()
  await expect(page.getByLabel('새 기준선 이름')).toHaveValue('현행 기준선')
  await page.getByRole('button', { name: '기준선 만들기' }).click()
  const row = page.getByRole('table', { name: '기준선 목록' }).getByRole('row', { name: '현행 기준선' })
  await expect(row).toContainText('관리자')
  await page.screenshot({ path: info.outputPath('baselines-page.png'), fullPage: true })

  // 2. ba1 renames the 화면.
  await batch({ edits: [{ itemId: id, field: 'name', value: '바뀐 기준 화면' }] })

  // 3. The 화면 list as of the baseline: the old name, read only.
  await row.getByRole('link', { name: '화면', exact: true }).click()
  await expect(page).toHaveURL(/\/baselines\/\d+\/lists\/SCREEN$/)
  const frozen = page.getByRole('grid', { name: '화면 (기준선)' })
  await expect(frozen).toBeVisible()
  await expect(page.getByText('기준선 · 현행 기준선')).toBeVisible()
  const name = await cell(frozen, 0, '화면명')
  await expect(await cell(frozen, 0, '화면ID')).toHaveText(code)
  await expect(name).toHaveText('기준 화면')
  await expect(name).toHaveAttribute('aria-readonly', 'true')
  await expect(page.getByRole('button', { name: '행 추가' })).toHaveCount(0)
  await page.screenshot({ path: info.outputPath('frozen-list.png') })
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: '엑셀 내보내기' }).click()
  expect((await download).suggestedFilename()).toMatch(/_화면_현행 기준선_\d{8}\.xlsx$/)

  // 4. 기준선 비교 in the live list's detail: the name then and now.
  await page.goto('/lists/SCREEN')
  await expect(page.locator('section.listpage[data-live="true"]')).toBeVisible()
  const grid = page.getByRole('grid', { name: '화면' })
  await (await cell(grid, 0, '화면명')).click()
  await expect(await cell(grid, 0, '화면명')).toHaveText('바뀐 기준 화면')
  await page.keyboard.press('ControlOrMeta+Enter')
  const drawer = page.getByRole('complementary', { name: '항목 상세' })
  await drawer.getByRole('tab', { name: '기준선 비교' }).click()
  await expect(drawer.getByLabel('비교할 기준선')).toContainText('현행 기준선')
  const compare = drawer.getByRole('table', { name: '기준선 비교' })
  await expect(compare.getByRole('row', { name: '화면명' }).getByRole('cell')).toHaveText(['기준 화면', '바뀐 기준 화면'])
  await expect(compare.getByRole('row', { name: '화면명' })).toContainText('변경')
  await expect(drawer.getByRole('status')).toHaveText('기준선 이후 1개 값이 바뀌었습니다.')
  await page.screenshot({ path: info.outputPath('baseline-compare.png') })

  // 5. admin deletes it after the dialog that names it.
  await page.goto('/baselines')
  await row.getByRole('button', { name: '삭제' }).click()
  const confirm = page.getByRole('alertdialog', { name: '기준선 ‘현행 기준선’을(를) 삭제할까요?' })
  await expect(confirm).toBeVisible()
  await confirm.getByRole('button', { name: '취소' }).click()
  await expect(confirm).toBeHidden()
  await expect(row).toBeVisible()
  await row.getByRole('button', { name: '삭제' }).click()
  await confirm.getByRole('button', { name: '삭제' }).click()
  await expect(confirm).toBeHidden()
  await expect(page.getByText('아직 기준선이 없습니다.')).toBeVisible()
  expect(await admin.get(`/api/projects/${projectId}/baselines`)).toEqual([])
})

test('a user who is not ADMIN reads the baselines but neither takes nor deletes one', async ({ page }) => {
  await admin.post(`/api/projects/${projectId}/baselines`, { name: `읽기 ${Date.now()}` })
  try {
    await loginAs(page, 'ba1')
    await page.goto('/baselines')
    await expect(page.getByRole('table', { name: '기준선 목록' })).toBeVisible()
    await expect(page.getByRole('button', { name: '기준선 만들기' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: '삭제' })).toHaveCount(0)
  } finally {
    for (const b of (await admin.get(`/api/projects/${projectId}/baselines`)) as Baseline[]) {
      await admin.del(`/api/projects/${projectId}/baselines/${b.id}`)
    }
  }
})
