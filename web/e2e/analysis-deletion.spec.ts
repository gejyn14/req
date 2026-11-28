import { expect, test, type Locator, type Page } from '@playwright/test'
import { apiAs, loginAs, type ApiClient } from './support'

/**
 * The user's ruling of 2026-11-28: a rerun of the 현행 분석 shows what the newer file no longer has as 삭제 제안 for the
 * BA. The first file has 화면 1 to 4, 화면 3 using a 프로그램; the newer one drops 화면 2, 3 and 4. The BA reads 화면 3's
 * 삭제 제안 with what it is linked to, leaves 화면 4, and moves 화면 2 and 3 to 휴지통 at once after reading how many links
 * go with them. With SHOTS_DIR set, each screen is kept there at 1440 px.
 */
test.describe.configure({ mode: 'serial' })
test.use({ viewport: { width: 1440, height: 900 } })

const t = Date.now()
const code = (n: number) => `D${t}-SCR-${n}`
const pgm = `D${t}-PGM-1`
let admin: ApiClient
let ba1: ApiClient
let projectId: number
let bizName: string
let ba1Id: number
let ba1Biz: number[]

const shot = (page: Page, name: string) =>
  page.screenshot({ path: process.env.SHOTS_DIR ? `${process.env.SHOTS_DIR}/${name}.png` : test.info().outputPath(`${name}.png`) })

function analysis(v: 1 | 2) {
  const screens = (v === 1 ? [1, 2, 3, 4] : [1]).map((n) => ({
    type: '화면', biz: bizName, code: code(n), name: `없어질 화면 ${n}`, fields: { 화면유형: '조회', '화면 내용': `내용 ${n}`, '메뉴 경로': `메뉴 ${n}` },
    ...(n === 3 ? { links: { 사용: [pgm] } } : {}),
  }))
  return {
    format: 'req-analysis/1', analyzedAt: v === 1 ? '2026-12-01' : '2026-12-08', tool: 'e2e',
    items: [...screens, { type: '프로그램', biz: bizName, code: pgm, name: '남는 프로그램', fields: { '프로그램 유형': '온라인', 설명: '남는 프로그램입니다.' } }],
  }
}

test.beforeAll(async () => {
  admin = await apiAs('admin')
  ba1 = await apiAs('ba1')
  projectId = ((await ba1.get('/api/projects')) as { id: number }[])[0].id
  bizName = `삭제 제안 ${t}`
  const bizId = ((await admin.post(`/api/admin/projects/${projectId}/biz`, { code: `AD${t}`, name: bizName })) as { id: number }).id
  ba1Id = ((await ba1.get('/api/auth/me')) as { id: number }).id
  ba1Biz = ((await admin.get(`/api/admin/projects/${projectId}/user-biz`)) as Record<string, number[]>)[String(ba1Id)] ?? []
  await admin.put(`/api/admin/users/${ba1Id}/biz`, { bizIds: [...ba1Biz, bizId] })
})

test.afterAll(async () => {
  await admin.put(`/api/admin/users/${ba1Id}/biz`, { bizIds: ba1Biz })
})

async function upload(page: Page, v: 1 | 2): Promise<Locator> {
  await page.goto('/analysis')
  await page.locator('section.analysispage input[type=file]').setInputFiles({
    name: `analysis-v${v}.json`, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(analysis(v))),
  })
  const run = page.getByRole('region', { name: '가져오기 결과' })
  await expect(run.getByRole('status')).toHaveText('완료', { timeout: 30_000 })
  return run
}

async function openList(page: Page): Promise<Locator> {
  await page.goto('/lists/SCREEN')
  await expect(page.locator('section.listpage[data-live="true"]')).toBeVisible()
  await page.getByRole('columnheader', { name: '화면ID', exact: true }).hover()
  await page.getByRole('button', { name: '화면ID 열 메뉴' }).click()
  await page.getByRole('menu', { name: '화면ID 열' }).getByRole('menuitem', { name: '필터…' }).click()
  await page.getByRole('combobox', { name: '조건' }).selectOption('contains')
  await page.getByRole('textbox', { name: '값' }).fill(`D${t}-`)
  await page.getByRole('button', { name: '적용' }).click()
  return page.getByRole('grid', { name: '화면' })
}

async function cell(page: Page, c: string, label: string): Promise<Locator> {
  const r = await page.locator(`[role=gridcell][data-col=code]`).filter({ hasText: new RegExp(`^${c}$`) }).getAttribute('data-r')
  const key = await page.getByRole('columnheader', { name: label, exact: true }).getAttribute('data-col')
  return page.locator(`[role=gridcell][data-r="${r}"][data-col="${key}"]`)
}

const idOf = async (c: string) =>
  ((await ba1.get(`/api/projects/${projectId}/items?type=SCREEN`)) as { items: { id: number; code: string }[] }).items.find((i) => i.code === c)!.id

test('the newer file proposes deleting the 화면 it no longer has, each saying what it is linked to', async ({ page }) => {
  await loginAs(page, 'ba1')
  await upload(page, 1)
  const run = await upload(page, 2)
  await expect(run.getByRole('list', { name: '요약' })).toContainText('삭제 제안 3')
  for (const n of [2, 3, 4]) {
    expect(((await ba1.get(`/api/items/${await idOf(code(n))}/analysis`)) as { proposals: Record<string, unknown> }).proposals).toHaveProperty('delete')
  }

  await page.goto(`/items/${await idOf(code(3))}`)
  const props = page.getByRole('region', { name: '현행 분석' }).getByRole('list', { name: '제안' })
  await expect(props).toContainText('삭제 제안')
  await expect(props).toContainText(`현행 분석 2026-12-08에 없습니다. 지금 연결 1건: 사용 ${pgm}`)
  await expect(props.getByRole('button', { name: '휴지통으로' })).toBeVisible()
  await shot(page, 'r2-detail-deletion')
})

test('from the list a BA leaves one and moves two to 휴지통 at once, told how many links go with them', async ({ page }) => {
  await loginAs(page, 'ba1')
  const grid = await openList(page)
  await (await cell(page, code(4), '화면명')).click()
  const bar = page.getByRole('region', { name: '현행 분석 삭제 제안' })
  await expect(bar).toContainText(`${code(4)} 현행 분석 2026-12-08에 없습니다`)
  await shot(page, 'r2-list-deletion-bar')
  await bar.getByRole('button', { name: '그대로 두기' }).click()
  await expect(page.getByText('그대로 두었습니다.')).toBeVisible()
  await expect(bar).toBeHidden()

  await (await cell(page, code(2), '화면명')).click()
  await (await cell(page, code(3), '화면명')).click({ modifiers: ['Shift'] })
  await page.getByRole('button', { name: '삭제 제안 받아들이기' }).click()
  const dialog = page.getByRole('alertdialog', { name: '2건을 휴지통으로 옮길까요?' })
  await expect(dialog).toContainText('걸린 연결 1건도 함께 보이지 않게 됩니다.')
  await shot(page, 'r2-list-deletion-confirm')
  await dialog.getByRole('button', { name: '휴지통으로' }).click()
  await expect(page.getByText('2건을 휴지통으로 옮겼습니다.')).toBeVisible()
  await expect(grid.getByRole('row').filter({ hasText: code(2) })).toHaveCount(0)
  await expect(grid.getByRole('row').filter({ hasText: code(3) })).toHaveCount(0)
  await expect(grid.getByRole('row').filter({ hasText: code(4) })).toHaveCount(1)
  await expect(grid.getByRole('row').filter({ hasText: code(1) })).toHaveCount(1)
})
