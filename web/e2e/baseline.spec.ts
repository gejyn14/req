import { expect, test, type Browser, type Locator, type Page } from '@playwright/test'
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
  const drawer = page.getByRole('region', { name: '항목 상세' })
  await drawer.getByRole('tab', { name: '기준선 비교' }).click()
  await expect(drawer.getByLabel('비교할 기준선')).toContainText('현행 기준선')
  const compare = drawer.getByRole('table', { name: '기준선 비교' })
  await expect(compare.getByRole('row', { name: '화면명' }).getByRole('cell')).toHaveText(['기준 화면', '바뀐 기준 화면'])
  await expect(compare.getByRole('row', { name: '화면명' })).toContainText('변경')
  await expect(drawer.getByRole('status').filter({ hasText: /^기준선/ })).toHaveText('기준선 이후 1개 값이 바뀌었습니다.')
  await page.screenshot({ path: info.outputPath('baseline-compare.png') })

  // 5. admin deletes it after the dialog that names it.
  await page.goto('/baselines')
  await row.getByRole('button', { name: '삭제' }).click()
  const confirm = page.getByRole('alertdialog', { name: '기준선 ‘현행 기준선’을 삭제할까요?' })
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

async function person(browser: Browser, login: string): Promise<Page> {
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage()
  await loginAs(page, login)
  return page
}

const drawingRegion = (page: Page) => page.getByRole('region', { name: '화면 그림' })

/** ba1 puts one more 버튼 on the 화면's drawing and waits until it is saved. */
async function addButton(page: Page, screenId: number, buttons: number) {
  await page.goto(`/items/${screenId}?tab=drawing`)
  await expect(drawingRegion(page)).toBeVisible()
  await expect(page.locator('.drawtab .docstatus')).toHaveText('저장됨')
  await page.getByRole('complementary', { name: '그림 요소' }).getByRole('button', { name: '버튼', exact: true })
    .dragTo(drawingRegion(page), { targetPosition: { x: 80, y: 60 + 60 * buttons } })
  await expect(drawingRegion(page).locator('.react-flow__node')).toHaveCount(buttons + 1)
  await expect(page.locator('.drawtab .docstatus')).toHaveText('저장됨')
}

test('a 기준선 (현행 확정) keeps a 화면\'s document and drawing; after ba1 edits a paragraph, the drawing and a cell, the 화면 list against it marks 변경 on that row only and 기준선 비교 shows the paragraph and the cell; a 컬럼 widened and a link added mark its 테이블', async ({ browser }, info) => {
  const t = Date.now()
  const here = (await admin.post(`/api/admin/projects/${projectId}/biz`, { code: `B${t}`, name: `기준선 문서 ${t}` })) as { id: number }
  const ba1Id = ((await ba1.get('/api/auth/me')) as { id: number }).id
  const ba1Biz = ((await admin.get(`/api/admin/projects/${projectId}/user-biz`)) as Record<string, number[]>)[String(ba1Id)] ?? []
  await admin.put(`/api/admin/users/${ba1Id}/biz`, { bizIds: [...ba1Biz, here.id] })
  const a = await person(browser, 'ba1')
  const m = await person(browser, 'admin')
  try {
    const r = await batch({ creates: [{ type: 'SCREEN', values: { name: `계좌 조회 ${t}`, biz: here.id } }] })
    expect(r.rejected).toEqual([])
    const id = r.createdIds[0]!
    await batch({ moves: [{ itemId: id, afterId: null }] })
    // A 테이블 with one 컬럼, and a 프로그램 that will come to use it.
    const made = await batch({ creates: [
      { type: 'TABLE', values: { name: `계좌 테이블 ${t}`, biz: here.id } },
      { type: 'PROGRAM', values: { name: `계좌 조회 프로그램 ${t}`, biz: here.id } },
    ] })
    expect(made.rejected).toEqual([])
    const [table, program] = made.createdIds as number[]
    const col = await batch({ creates: [{ type: 'TABLE_COLUMN', parentId: table, values: { name: '계좌번호', 'fields.data_type': 'CHAR(10)' } }] })
    expect(col.rejected).toEqual([])
    const column = col.createdIds[0]!
    const before = `kq${t}a`
    const after = `kq${t}b`
    const search = async (word: string) => ((await ba1.get(`/api/projects/${projectId}/documents/search?q=${word}`)) as unknown[]).length

    // 1. ba1 draws a 버튼 and writes the 화면설계서: a paragraph and the drawing; the word typed last is in the readable copy.
    await addButton(a, id, 0)
    await a.getByRole('tab', { name: '문서' }).click()
    await expect(a.locator('.docstatus')).toHaveText('저장됨')
    const body = a.getByRole('textbox', { name: '문서' })
    await body.click()
    await a.keyboard.type('계좌번호로 조회한다.')
    await a.keyboard.press('Enter')
    await a.getByRole('button', { name: '화면 그림 넣기' }).click()
    await expect(body.locator('[data-type="screenDrawing"] .dwat')).toHaveCount(1)
    await body.locator('p', { hasText: '계좌번호로' }).click()
    await a.keyboard.press('End')
    await a.keyboard.type(` ${before}`)
    await expect(a.locator('.docstatus')).toHaveText('저장됨')
    await expect.poll(() => search(before), { timeout: 20_000 }).toBe(1)

    // 2. admin takes a 기준선 at 현행 확정.
    await m.goto('/baselines')
    // the list first: when it comes back empty the page puts 현행 기준선 in the name, which would land in the middle of a fill
    await expect(m.getByRole('table', { name: '기준선 목록' }).or(m.getByText('아직 기준선이 없습니다.'))).toBeVisible()
    const name = `문서 기준선 ${t}`
    await m.getByLabel('새 기준선 이름').fill(name)
    await m.getByRole('combobox', { name: '단계' }).selectOption({ label: '현행 확정' })
    await m.getByRole('button', { name: '기준선 만들기' }).click()
    const row = m.getByRole('table', { name: '기준선 목록' }).getByRole('row', { name })
    await expect(row.getByRole('cell').nth(1)).toHaveText('현행 확정')
    const baseline = ((await admin.get(`/api/projects/${projectId}/baselines`)) as (Baseline & { documentCount: number })[]).find((b) => b.name === name)!
    expect(baseline.documentCount).toBeGreaterThanOrEqual(1)
    await m.screenshot({ path: info.outputPath('baselines-stages-1440.png'), fullPage: true })

    // 3. ba1 adds a 버튼 to the drawing, a sentence to the paragraph, and renames the 화면.
    await addButton(a, id, 1)
    await a.getByRole('tab', { name: '문서' }).click()
    await expect(a.locator('.docstatus')).toHaveText('저장됨')
    await body.locator('p', { hasText: '계좌번호로' }).click()
    await a.keyboard.press('End')
    await a.keyboard.type(` 고객번호로도 조회한다 ${after}`)
    await expect(a.locator('.docstatus')).toHaveText('저장됨')
    await expect.poll(() => search(after), { timeout: 20_000 }).toBe(1)
    await batch({ edits: [{ itemId: id, field: 'name', value: `고객 계좌 조회 ${t}` }] })
    // ... and widens the 테이블's 컬럼, and the 프로그램 comes to use the 테이블.
    await batch({ edits: [{ itemId: column, field: 'fields.data_type', value: 'CHAR(12)' }] })
    await ba1.post('/api/links', { type: 'USES', fromId: program, toId: table, attrs: {} })

    // 4. The 화면 list against the 기준선: 변경 on that row only, with what changed.
    await m.goto('/lists/SCREEN')
    await expect(m.locator('section.listpage[data-live="true"]')).toBeVisible()
    await m.getByRole('button', { name: '기준선 비교', exact: true }).click()
    const controls = m.getByRole('group', { name: '기준선 비교' })
    await expect(controls.getByLabel('비교할 시점')).toHaveValue(String(baseline.id))
    await expect(controls.getByLabel('비교 결과')).toHaveText('변경 1 · 추가 0 · 삭제 0')
    const grid = m.getByRole('grid', { name: '화면' })
    await expect(await cell(grid, 0, '비교')).toHaveText('변경')
    await expect(await cell(grid, 0, '바뀐 곳')).toHaveText('화면명, 문서, 그림')
    await expect(await cell(grid, 0, '화면명')).toHaveClass(/\bchg\b/)
    await expect(await cell(grid, 1, '비교')).toHaveText('')
    await controls.getByRole('button', { name: '바뀐 행만' }).click()
    await expect(controls.getByRole('button', { name: '바뀐 행만' })).toHaveAttribute('aria-pressed', 'true')
    await expect(grid.locator('[role=gridcell][data-r="1"]')).toHaveCount(0)
    await expect(await cell(grid, 0, '화면명')).toHaveText(`고객 계좌 조회 ${t}`)
    await m.screenshot({ path: info.outputPath('list-compare-1440.png') })

    // 5. 기준선 비교 in its detail: the cell then and now, the paragraph, and the drawing.
    await (await cell(grid, 0, '화면명')).click()
    await m.keyboard.press('ControlOrMeta+Enter')
    const drawer = m.getByRole('region', { name: '항목 상세' })
    await drawer.getByRole('tab', { name: '기준선 비교' }).click()
    await expect(drawer.getByLabel('비교할 기준선')).toHaveValue(String(baseline.id))
    await expect(drawer.getByRole('status').filter({ hasText: /^기준선/ })).toHaveText('기준선 이후 1개 값과 문서가 바뀌었습니다.')
    const compare = drawer.getByRole('table', { name: '기준선 비교' })
    await expect(compare.getByRole('row', { name: '화면명' }).getByRole('cell')).toHaveText([`계좌 조회 ${t}`, `고객 계좌 조회 ${t}`])
    const doc = drawer.getByRole('region', { name: '문서 비교' })
    const edit = doc.getByRole('listitem')
    await expect(edit).toHaveCount(1)
    await expect(edit.locator('.bkind')).toHaveText('문단')
    await expect(edit.locator('del')).toHaveText(`계좌번호로 조회한다. ${before}`)
    await expect(edit.locator('ins')).toHaveText(`계좌번호로 조회한다. ${before} 고객번호로도 조회한다 ${after}`)
    await expect(doc.getByText('그림이 바뀌었습니다.')).toBeVisible()
    await m.screenshot({ path: info.outputPath('baseline-compare-document-1440.png') })

    // 6. The document as the 기준선 keeps it: read only, the paragraph then, the drawing with its one 버튼.
    await doc.getByRole('link', { name: '기준선 문서 보기' }).click()
    await expect(m).toHaveURL(new RegExp(`/baselines/${baseline.id}/items/${id}$`))
    const kept = m.getByRole('textbox', { name: '문서 (기준선)' })
    await expect(kept).toContainText(`계좌번호로 조회한다. ${before}`)
    await expect(kept).not.toContainText(after)
    await expect(kept).toHaveAttribute('contenteditable', 'false')
    await expect(m.getByText(`기준선 · ${name} · 현행 확정`)).toBeVisible()
    await expect(kept.locator('.drawpreview .dwat')).toHaveCount(1)
    await m.screenshot({ path: info.outputPath('baseline-document-1440.png') })

    // 7. The 테이블 list against the 기준선: its row 변경 for the 컬럼 and the link, and its 기준선 비교 names both.
    await m.goto('/lists/TABLE')
    await expect(m.locator('section.listpage[data-live="true"]')).toBeVisible()
    await m.getByRole('button', { name: '기준선 비교', exact: true }).click()
    const tables = m.getByRole('grid', { name: '테이블' })
    await expect(m.getByRole('group', { name: '기준선 비교' }).getByLabel('비교 결과')).toHaveText('변경 1 · 추가 0 · 삭제 0')
    await m.getByRole('group', { name: '기준선 비교' }).getByRole('button', { name: '바뀐 행만' }).click()
    await expect(tables.locator('[role=gridcell][data-r="1"]')).toHaveCount(0)
    await expect(await cell(tables, 0, '테이블 논리명')).toHaveText(`계좌 테이블 ${t}`)
    await expect(await cell(tables, 0, '비교')).toHaveText('변경')
    await expect(await cell(tables, 0, '바뀐 곳')).toHaveText('컬럼 1건, 연결 1건')
    await (await cell(tables, 0, '테이블 논리명')).click()
    await m.keyboard.press('ControlOrMeta+Enter')
    const detail = m.getByLabel('항목 상세', { exact: true })
    await detail.getByRole('tab', { name: '기준선 비교' }).click()
    await expect(detail.getByRole('status').filter({ hasText: /^기준선/ })).toHaveText('기준선 이후 컬럼 1건과 연결 1건이 바뀌었습니다.')
    const columns = detail.getByRole('region', { name: '컬럼 비교' })
    await expect(columns.getByRole('listitem')).toHaveCount(1)
    await expect(columns.getByRole('listitem')).toContainText('계좌번호')
    await expect(columns.locator('.bcell .bkind')).toHaveText('데이터 타입')
    await expect(columns.locator('.bcell del')).toHaveText('CHAR(10)')
    await expect(columns.locator('.bcell ins')).toHaveText('CHAR(12)')
    const programCode = ((await ba1.get(`/api/items/${program}`)) as { code: string }).code
    const linked = detail.getByRole('region', { name: '연결 비교' })
    await expect(linked.getByRole('listitem')).toHaveText([`추가사용처${programCode} 계좌 조회 프로그램 ${t}`])
    await m.screenshot({ path: info.outputPath('baseline-compare-children-links-1440.png') })
  } finally {
    await a.context().close()
    await m.context().close()
    await admin.put(`/api/admin/users/${ba1Id}/biz`, { bizIds: ba1Biz })
    for (const b of (await admin.get(`/api/projects/${projectId}/baselines`)) as Baseline[]) {
      await admin.del(`/api/projects/${projectId}/baselines/${b.id}`)
    }
  }
})
