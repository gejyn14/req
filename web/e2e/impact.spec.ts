import { expect, test, type Browser, type Locator, type Page } from '@playwright/test'
import { apiAs, loginAs, filterMenu, type ApiClient } from './support'

test.describe.configure({ mode: 'serial' })

let admin: ApiClient
let ba1: ApiClient
let projectId: number
let mgId: number

test.beforeAll(async () => {
  admin = await apiAs('admin')
  ba1 = await apiAs('ba1')
  projectId = ((await ba1.get('/api/projects')) as { id: number }[])[0].id
  mgId = ((await ba1.get(`/api/projects/${projectId}/biz`)) as { id: number; code: string }[]).find((b) => b.code === 'MG')!.id
})

const batch = (b: unknown) => ba1.post(`/api/projects/${projectId}/batch`, b) as Promise<{ createdIds: (number | null)[]; rejected: unknown[] }>

/** An item of 업무 MG by ba1, at the top of its list. */
async function topItem(type: string, values: Record<string, unknown>): Promise<number> {
  const r = await batch({ creates: [{ type, values: { biz: mgId, ...values } }] })
  expect(r.rejected).toEqual([])
  const id = r.createdIds[0]!
  expect((await batch({ moves: [{ itemId: id, afterId: null }] })).rejected).toEqual([])
  return id
}

const flagsOf = async (id: number) => ((await admin.get(`/api/items/${id}/impact-count`)) as { count: number }).count

/** Earlier specs' changes may have flagged programs: cleared, so 영향확인 필요 keeps only what this spec raises. */
async function clearProgramFlags(): Promise<void> {
  const list = (await admin.get(`/api/projects/${projectId}/items?type=PROGRAM`)) as { impactCounts: Record<string, number> }
  for (const id of Object.keys(list.impactCounts)) await admin.post(`/api/items/${id}/impact/ack`)
}

async function signedIn(browser: Browser, login: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage()
  await loginAs(page, login)
  return page
}

async function openList(page: Page, type: string, label: string): Promise<Locator> {
  await page.goto(`/lists/${type}`)
  await expect(page.locator('section.listpage[data-live="true"]')).toBeVisible()
  const grid = page.getByRole('grid', { name: label })
  await expect(grid).toBeVisible()
  return grid
}

const nameCell = (grid: Locator, name: string) => grid.locator('[role=gridcell][data-col="name"]', { hasText: new RegExp(`^${name}$`) })

/** The 영향확인 mark on the row number of the row named `name`. */
async function markOf(grid: Locator, name: string): Promise<Locator> {
  const cell = nameCell(grid, name)
  await expect(cell).toBeVisible()
  return grid.locator(`[role=rowheader][data-rh="${await cell.getAttribute('data-r')}"] .grnimp`)
}

test('a 신규 table renamed by ba1 marks the program that uses it within 2 s; dev1 checks why and confirms, and the mark goes for both', async ({ browser }) => {
  await clearProgramFlags()
  const t = Date.now()
  const newTable = `TN${t}`
  const curTable = `TC${t}`
  const flagged = `영향 프로그램 ${t}`
  const quiet = `현행 프로그램 ${t}`
  const tableId = await topItem('TABLE', { code: newTable, name: `신규 테이블 ${t}`, origin: 'NEW' })
  const curId = await topItem('TABLE', { code: curTable, name: `현행 테이블 ${t}` })
  const flaggedId = await topItem('PROGRAM', { code: `PN${t}`, name: flagged, owner: 'dev1' })
  const quietId = await topItem('PROGRAM', { code: `PC${t}`, name: quiet, owner: 'dev1' })
  await ba1.post('/api/links', { type: 'USES', fromId: flaggedId, toId: tableId, attrs: { crud: 'R' } })
  await ba1.post('/api/links', { type: 'USES', fromId: quietId, toId: curId, attrs: { crud: 'R' } })

  const d = await signedIn(browser, 'dev1')
  const programsOfD = await openList(d, 'PROGRAM', '프로그램')
  const b = await signedIn(browser, 'ba1')
  const programsOfB = await openList(b, 'PROGRAM', '프로그램')
  const tables = await openList(await b.context().newPage(), 'TABLE', '테이블')
  const markOfD = await markOf(programsOfD, flagged)
  const markOfB = await markOf(programsOfB, flagged)
  await expect(markOfD).toHaveCount(0)

  // ba1 renames the 신규 table; within 2 s dev1's list marks the program that uses it.
  await nameCell(tables, `신규 테이블 ${t}`).click()
  await tables.page().keyboard.type(`신규 테이블 ${t} 수정`)
  await tables.page().keyboard.press('Enter')
  const renamed = Date.now()
  await expect(markOfD).toBeVisible({ timeout: 2000 })
  const took = Date.now() - renamed
  test.info().annotations.push({ type: 'impact-mark-ms', description: String(took) })
  await expect(markOfD).toHaveAttribute('title', '영향확인 필요 1건')
  await expect(markOfB).toBeVisible()
  await expect(await markOf(programsOfD, quiet)).toHaveCount(0)

  // 영향확인 필요, under 보기, keeps only that program; 보기 says one view is on.
  await (await filterMenu(d, '영향확인 필요')).click()
  const view = d.locator('header.listhead').getByRole('button', { name: '필터', exact: true })
  await expect(view.locator('.viewcount')).toHaveText('1')
  await expect(programsOfD.locator('[role=rowheader]')).toHaveCount(1)
  await expect(nameCell(programsOfD, flagged)).toBeVisible()
  const toggle = await filterMenu(d, '영향확인 필요')
  await expect(toggle).toHaveAttribute('aria-checked', 'true')
  await toggle.click()
  await expect(nameCell(programsOfD, quiet)).toBeVisible()
  await expect(view.locator('.viewcount')).toHaveCount(0)

  // dev1 sees why, and 영향확인 완료 clears the mark in both lists.
  await nameCell(programsOfD, flagged).click()
  await d.keyboard.press('ControlOrMeta+Enter')
  const drawer = d.getByRole('complementary', { name: '항목 상세' })
  const why = drawer.getByRole('region', { name: '진행' }).getByRole('group', { name: '영향확인 필요' })
  await expect(why.getByRole('listitem')).toHaveText([new RegExp(`^김민준님이 \\d{2}-\\d{2} \\d{2}:\\d{2}에 ${newTable}[을를] 바꿨습니다\\. 이름: 신규 테이블 ${t} → 신규 테이블 ${t} 수정$`)])
  await why.getByRole('button', { name: '영향확인 완료', exact: true }).click()
  await expect(drawer.getByRole('region', { name: '진행' })).toHaveCount(0)
  await expect(markOfD).toHaveCount(0)
  await expect(markOfB).toHaveCount(0)
  expect(await flagsOf(flaggedId)).toBe(0)

  // A 현행 table's rename flags nothing. The 신규 table renamed after it marks its program again: the 현행 one was
  // handled by then (one lane, in order).
  expect((await batch({ edits: [{ itemId: curId, field: 'name', value: `현행 테이블 ${t} 수정` }] })).rejected).toEqual([])
  expect((await batch({ edits: [{ itemId: tableId, field: 'name', value: `신규 테이블 ${t} 다시` }] })).rejected).toEqual([])
  await expect(markOfD).toBeVisible()
  await expect(await markOf(programsOfD, quiet)).toHaveCount(0)
  expect(await flagsOf(quietId)).toBe(0)
})
