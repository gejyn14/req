import { expect, test, type Locator, type Page } from '@playwright/test'
import { apiAs, loginAs, type ApiClient } from './support'

/**
 * Brief A1: a BA brings in a 현행 분석 for a test 업무, confirms two rows, edits one field of a third, then brings in an
 * improved file. Confirmed rows and the edited field keep their values and show proposals, the untouched rows take the
 * new values, and a proposal is applied from its cell. With SHOTS_DIR set, each screen is kept there at 1440 px.
 */
test.describe.configure({ mode: 'serial' })
test.use({ viewport: { width: 1440, height: 900 } })

const t = Date.now()
const code = (n: number) => `E${t}-SCR-${n}`
let admin: ApiClient
let projectId: number
let bizName: string
let ba1Id: number
let ba1Biz: number[]

const shot = (page: Page, name: string) =>
  page.screenshot({ path: process.env.SHOTS_DIR ? `${process.env.SHOTS_DIR}/${name}.png` : test.info().outputPath(`${name}.png`) })

/** Four 화면; `v` 1 is the first analysis, 2 the improved one. */
function analysis(v: 1 | 2) {
  return {
    format: 'req-analysis/1',
    analyzedAt: v === 1 ? '2026-12-01' : '2026-12-08',
    tool: 'e2e',
    items: [1, 2, 3, 4].map((n) => ({
      type: '화면', biz: bizName, code: code(n), name: `분석 화면 ${n}`,
      fields: { 화면유형: '조회', '화면 내용': `${v}차 내용 ${n}`, '메뉴 경로': `${v}차 메뉴 ${n}` },
      children: [{ code: `IN_${n}`, name: `입력 ${n}`, fields: { 입출력: '입력' } }],
    })),
  }
}

test.beforeAll(async () => {
  admin = await apiAs('admin')
  const ba1 = await apiAs('ba1')
  projectId = ((await ba1.get('/api/projects')) as { id: number }[])[0].id
  bizName = `현행 분석 ${t}`
  const bizId = ((await admin.post(`/api/admin/projects/${projectId}/biz`, { code: `AE${t}`, name: bizName })) as { id: number }).id
  ba1Id = ((await ba1.get('/api/auth/me')) as { id: number }).id
  ba1Biz = ((await admin.get(`/api/admin/projects/${projectId}/user-biz`)) as Record<string, number[]>)[String(ba1Id)] ?? []
  await admin.put(`/api/admin/users/${ba1Id}/biz`, { bizIds: [...ba1Biz, bizId] })
})

test.afterAll(async () => {
  await admin.put(`/api/admin/users/${ba1Id}/biz`, { bizIds: ba1Biz })
})

async function upload(page: Page, v: 1 | 2): Promise<Locator> {
  const run = await send(page, `analysis-v${v}.json`, analysis(v))
  await expect(run.getByRole('status')).toHaveText('완료', { timeout: 30_000 })
  return run
}

async function send(page: Page, name: string, file: unknown): Promise<Locator> {
  await page.goto('/analysis')
  await page.locator('section.analysispage input[type=file]').setInputFiles({
    name, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(file)),
  })
  return page.getByRole('region', { name: '가져오기 결과' })
}

async function openList(page: Page): Promise<Locator> {
  await page.goto('/lists/SCREEN')
  await expect(page.locator('section.listpage[data-live="true"]')).toBeVisible()
  await page.getByRole('columnheader', { name: '화면ID', exact: true }).hover()
  await page.getByRole('button', { name: '화면ID 열 메뉴' }).click()
  await page.getByRole('menu', { name: '화면ID 열' }).getByRole('menuitem', { name: '필터…' }).click()
  await page.getByRole('combobox', { name: '조건' }).selectOption('contains')
  await page.getByRole('textbox', { name: '값' }).fill(`E${t}-`)
  await page.getByRole('button', { name: '적용' }).click()
  return page.getByRole('grid', { name: '화면' })
}

/** The cell of the row whose 화면ID is `c`, in the column headed `label`. */
async function cell(page: Page, c: string, label: string): Promise<Locator> {
  const r = await page.locator(`[role=gridcell][data-col=code]`).filter({ hasText: new RegExp(`^${c}$`) }).getAttribute('data-r')
  const key = await page.getByRole('columnheader', { name: label, exact: true }).getAttribute('data-col')
  return page.locator(`[role=gridcell][data-r="${r}"][data-col="${key}"]`)
}

const badge = (grid: Locator, c: string) => grid.getByRole('row').filter({ hasText: c }).getByLabel('AI 작성 · 검토 전')

test('a file with problems writes nothing and says, for each, the file, the item and the field', async ({ page }) => {
  const bad = analysis(1)
  bad.items[1] = { ...bad.items[1], name: '', fields: { ...bad.items[1].fields, 없는필드: 'x' } }
  ;(bad.items[2] as Record<string, unknown>).links = { 사용: [`E${t}-PGM-없음`] }
  await loginAs(page, 'ba1')
  const run = await send(page, 'analysis-bad.json', bad)
  await expect(run.getByRole('status')).toHaveText('오류')
  await expect(run.getByRole('alert')).toHaveText('문제 3건이 있어 아무것도 쓰지 않았습니다. 고친 파일을 다시 가져오세요.')
  const problems = run.getByRole('table', { name: '문제' })
  await expect(problems.getByRole('row').filter({ hasText: code(2) }).filter({ hasText: 'name' })).toContainText('analysis-bad.json')
  await expect(problems.getByRole('row').filter({ hasText: '없는필드' })).toContainText(code(2))
  await expect(problems.getByRole('row').filter({ hasText: 'links.사용' })).toContainText(code(3))
  await expect(run.getByRole('button', { name: '오류 목록 받기' })).toBeVisible()
  await shot(page, 'a1-analysis-invalid')
  const list = (await (await apiAs('ba1')).get(`/api/projects/${projectId}/items?type=SCREEN`)) as { items: { code: string }[] }
  expect(list.items.filter((i) => i.code.startsWith(`E${t}-`))).toEqual([])
})

test('a BA imports, sees the marks, confirms two rows and edits a field of a third', async ({ page }) => {
  await loginAs(page, 'ba1')
  await page.goto('/lists/SCREEN')
  await page.getByRole('link', { name: '현행 분석 가져오기' }).click()
  await expect(page).toHaveURL(/\/analysis$/)
  const run = await upload(page, 1)
  await expect(run.getByRole('list', { name: '요약' })).toContainText('새로 만듦 4')
  await shot(page, 'a1-analysis-page')

  const grid = await openList(page)
  await expect(page.getByLabel('건수')).toHaveText(/(^| )4건( \(전체 [\d,]+건\))?$/)
  for (const n of [1, 2, 3, 4]) await expect(badge(grid, code(n))).toBeVisible()
  await page.getByRole('button', { name: 'AI 검토 전' }).click()
  await expect(page.getByRole('button', { name: 'AI 검토 전' })).toHaveAttribute('aria-pressed', 'true')
  await shot(page, 'a1-list-marks')

  // 검토 완료 of two selected rows: they lose the mark and leave the AI 검토 전 view, but the cursor's row stays where it
  // is until the view changes, as after any edit (grid/pins.ts); 구분 stays 현행
  await (await cell(page, code(1), '화면명')).click()
  await (await cell(page, code(2), '화면명')).click({ modifiers: ['Shift'] })
  await page.getByRole('button', { name: '검토 완료', exact: true }).click()
  await expect(page.getByText('2건을 검토 완료로 바꿨습니다.')).toBeVisible()
  await expect(grid.getByRole('row').filter({ hasText: code(1) })).toHaveCount(0)
  await expect(badge(grid, code(2))).toHaveCount(0)
  await expect(badge(grid, code(3))).toBeVisible()
  await page.getByRole('button', { name: 'AI 검토 전' }).click()
  await expect(grid.getByRole('row').filter({ hasText: code(1) })).toHaveCount(1)
  await expect(badge(grid, code(1))).toHaveCount(0)
  await expect(await cell(page, code(1), '구분')).toHaveText('현행')

  // a person's edit of 메뉴 경로 makes that field theirs
  await (await cell(page, code(3), '메뉴 경로')).click()
  await page.keyboard.type('사람이 고친 메뉴')
  await page.keyboard.press('Enter')
  await expect(await cell(page, code(3), '메뉴 경로')).toHaveText('사람이 고친 메뉴')
})

test('the improved file updates what is still the import\'s and proposes the rest; a proposal is applied from its cell', async ({ page }) => {
  await loginAs(page, 'ba1')
  await upload(page, 2)
  await shot(page, 'a1-analysis-rerun')
  const grid = await openList(page)

  // confirmed rows keep their values and show proposals
  for (const n of [1, 2]) {
    const content = await cell(page, code(n), '화면 내용')
    await expect(content).toHaveText(`1차 내용 ${n}`)
    await expect(content).toHaveClass(/\bprop\b/)
    await expect(content).toHaveAttribute('title', `현행 분석 제안: 2차 내용 ${n}`)
    await expect(await cell(page, code(n), '메뉴 경로')).toHaveText(`1차 메뉴 ${n}`)
  }
  // the edited field keeps the person's value; the rest of that unreviewed row updates
  const edited = await cell(page, code(3), '메뉴 경로')
  await expect(edited).toHaveText('사람이 고친 메뉴')
  await expect(edited).toHaveAttribute('title', '현행 분석 제안: 2차 메뉴 3')
  await expect(await cell(page, code(3), '화면 내용')).toHaveText('2차 내용 3')
  await expect(await cell(page, code(3), '화면 내용')).not.toHaveClass(/\bprop\b/)
  // the untouched row updates in place
  await expect(await cell(page, code(4), '화면 내용')).toHaveText('2차 내용 4')
  await expect(await cell(page, code(4), '메뉴 경로')).toHaveText('2차 메뉴 4')
  await expect(badge(grid, code(4))).toBeVisible()

  // apply from the cell
  await (await cell(page, code(1), '화면 내용')).click()
  const bar = page.getByRole('region', { name: '현행 분석 제안' })
  await expect(bar).toContainText('2차 내용 1')
  await shot(page, 'a1-list-proposal')
  await bar.getByRole('button', { name: '적용' }).click()
  await expect(await cell(page, code(1), '화면 내용')).toHaveText('2차 내용 1')
  await expect(await cell(page, code(1), '화면 내용')).not.toHaveClass(/\bprop\b/)
  await expect(bar).toBeHidden()
})

test('정보 and 문서 show the mark, 이력 names the import, and 현황 shows 검토율', async ({ page }) => {
  const ba1 = await apiAs('ba1')
  const list = (await ba1.get(`/api/projects/${projectId}/items?type=SCREEN`)) as { items: { id: number; code: string }[] }
  const id = list.items.find((i) => i.code === code(4))!.id
  await loginAs(page, 'ba1')
  await page.goto(`/items/${id}`)
  const strip = page.getByRole('region', { name: '현행 분석' })
  await expect(strip).toContainText('AI 작성 · 검토 전')
  // 정보 tags each field the import still holds; 문서 keeps the strip above it
  await expect(page.getByRole('form', { name: '정보' }).locator('.aifield').first()).toBeVisible()
  await shot(page, 'a1-detail-strip')
  await page.getByRole('tab', { name: '문서' }).click()
  await expect(strip).toContainText('AI 작성 · 검토 전')
  await page.getByRole('tab', { name: '이력' }).click()
  await expect(page.getByRole('tabpanel')).toContainText('현행 분석 2026-12-08')
  await strip.getByRole('button', { name: '검토 완료' }).click()
  await expect(strip).toContainText('검토 완료 · ')

  await page.goto('/status')
  const rates = page.getByRole('table', { name: '현행 분석 검토율' })
  await expect(rates.getByRole('row').filter({ hasText: bizName })).toContainText('3 / 4')
  await rates.scrollIntoViewIfNeeded()
  await shot(page, 'a1-status-review')
})
