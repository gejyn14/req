import { expect, test, type Locator, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { apiAs, loginAs, type ApiClient } from './support'
import { withCells } from './xlsx'

/**
 * A BA's day with link cells (F22), in a 업무 of its own: 200 code lists pasted into 관련 요구사항 of 200 화면 in one
 * request, the counts read and the one removal undone; a typo refused with its reason; then the list exported, three
 * link cells changed in the file, imported, 연결 추가 / 삭제 read in the preview and committed. With SHOTS_DIR set, the
 * screens are kept there at 1440 px.
 */
test.describe.configure({ mode: 'serial' })
test.use({ viewport: { width: 1440, height: 900 } })

const t = Date.now()
const N = 200
const COLUMN = 'link:REQ_ITEM:in'
let admin: ApiClient
let ba1: ApiClient
let projectId: number
let bizId: number
let baIds: number[] = []
let ba: string[] = []
let screens: number[] = []
let before: number[] = []
let me = 0

const shot = (page: Page, name: string) =>
  page.screenshot({ path: process.env.SHOTS_DIR ? `${process.env.SHOTS_DIR}/${name}.png` : test.info().outputPath(`${name}.png`) })

const code = (i: number) => `KC${t}${String(i).padStart(3, '0')}`

async function batch(creates: { type: string; values: Record<string, unknown> }[]): Promise<number[]> {
  const r = (await ba1.post(`/api/projects/${projectId}/batch`, { creates })) as { createdIds: number[]; rejected: unknown[] }
  expect(r.rejected).toEqual([])
  return r.createdIds
}

/** The codes a link cell lets a person read: its chips, and those "외 N건" names on hover. */
const codesIn = (cell: Locator) => cell.evaluate((el) => [...el.querySelectorAll('.chip')]
  .flatMap((c) => (c.classList.contains('chipmore') ? (c.getAttribute('title') ?? '').split(', ') : [c.textContent ?? '']))
  .sort())

/** The codes of the BA 요구사항 linked to the 화면. */
async function linked(screen: number): Promise<string[]> {
  const s = (await ba1.get(`/api/items/${screen}/links`)) as { links: { type: string; fromId: number }[]; ends: { id: number; code: string }[] }
  const codes = new Map(s.ends.map((e) => [e.id, e.code]))
  return s.links.filter((l) => l.type === 'REQ_ITEM').map((l) => codes.get(l.fromId)!).sort()
}

test.beforeAll(async () => {
  admin = await apiAs('admin')
  ba1 = await apiAs('ba1')
  projectId = ((await ba1.get('/api/projects')) as { id: number }[])[0].id
  bizId = ((await admin.post(`/api/admin/projects/${projectId}/biz`, { code: `K${t}`, name: `연결 칸 ${t}` })) as { id: number }).id
  me = ((await ba1.get('/api/auth/me')) as { id: number }).id
  before = ((await admin.get(`/api/admin/projects/${projectId}/user-biz`)) as Record<string, number[]>)[String(me)] ?? []
  await admin.put(`/api/admin/users/${me}/biz`, { bizIds: [...before, bizId] })
  baIds = await batch(Array.from({ length: 6 }, (_, i) => ({ type: 'BA_REQ', values: { biz: bizId, name: `연결 칸 요구 ${i} ${t}` } })))
  ba = await Promise.all(baIds.map(async (id) => ((await ba1.get(`/api/items/${id}`)) as { code: string }).code))
  screens = await batch(Array.from({ length: N }, (_, i) => ({ type: 'SCREEN', values: { biz: bizId, code: code(i), name: `연결 칸 화면 ${i}` } })))
  await ba1.post('/api/links', { type: 'REQ_ITEM', fromId: baIds[5], toId: screens[0], attrs: {} })
})

test.afterAll(async () => {
  await admin.put(`/api/admin/users/${me}/biz`, { bizIds: before })
})

test("a BA's day: paste 200 code lists, undo the removal, refuse a typo; export, change three cells, import and commit", async ({ page }) => {
  await loginAs(page, 'ba1')
  await page.goto(`/lists/SCREEN?biz=${bizId}`)
  await expect(page.locator('section.listpage[data-live="true"]')).toBeVisible()
  const grid = page.getByRole('grid', { name: '화면' })
  const cell = (r: number) => grid.locator(`[role=gridcell][data-r="${r}"][data-col="${COLUMN}"]`)
  await expect(grid.locator('[role=gridcell][data-r="0"][data-col="code"]')).toHaveText(code(0))
  // the link columns come after the template's fields, past the right edge at 1440 px
  await grid.evaluate((el) => { el.scrollLeft = el.scrollWidth })
  await expect(page.getByRole('columnheader', { name: '관련 요구사항', exact: true })).toBeVisible()
  await expect(cell(0)).toHaveText(ba[5])

  // 1. 200 code lists from Excel, a line break in the even ones' cells, in one request
  const requests: string[] = []
  page.on('request', (r) => {
    if (r.url().includes('/link-cells')) requests.push(r.url())
  })
  const clip = Array.from({ length: N }, (_, i) => (i % 2 === 0 ? `"${ba[0]}\n${ba[1]}"` : `${ba[2]}, ${ba[3]}`)).join('\r\n')
  await cell(0).click() // on its chip: the first click picks the cell
  await page.getByRole('textbox', { name: '셀 입력' }).evaluate((el, text) => {
    const data = new DataTransfer()
    data.setData('text/plain', text)
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  }, clip)
  const toast = page.getByRole('status').filter({ hasText: '연결 추가 400' })
  await expect(toast).toHaveText(`연결 추가 400 · 연결 삭제 1: ${ba[5]}되돌리기`)
  expect(requests).toHaveLength(1)
  await grid.evaluate((el) => { el.scrollTop = 0 }) // the paste leaves its last row in view
  // two codes don't fit in 160 px: the first shows, the second is "외 1건" and named on hover
  await expect(cell(0)).toContainText('외 1건')
  expect(await codesIn(cell(0))).toEqual([ba[0], ba[1]].sort())
  expect(await codesIn(cell(1))).toEqual([ba[2], ba[3]].sort())
  await shot(page, 'k2-pasted-column')

  // 2. the removal undone from the toast
  await toast.getByRole('button', { name: '되돌리기' }).click()
  await expect(page.getByRole('status').filter({ hasText: '연결 1건을 다시 걸었습니다' })).toBeVisible()
  await expect(cell(0)).toContainText('외 2건')
  expect(await codesIn(cell(0))).toEqual([ba[0], ba[1], ba[5]].sort())
  expect(await linked(screens[0])).toEqual([ba[0], ba[1], ba[5]].sort())
  expect(await linked(screens[199])).toEqual([ba[2], ba[3]].sort())

  // 3. a typo: the cell keeps its links, turns red and says why
  const typo = `REQ-X-${t}`
  await cell(2).click()
  await page.keyboard.type(typo)
  await page.keyboard.press('Enter')
  await expect(cell(2)).toHaveClass(/rejected/)
  await expect(cell(2)).toHaveAttribute('title', new RegExp(`^${typo}(은|는) 이 프로젝트에 없습니다\\.$`))
  await expect(page.getByRole('status').filter({ hasText: '1칸 중 1칸은 넣지 않았습니다' })).toBeVisible()
  await cell(2).hover()
  await shot(page, 'k2-refused-cell')
  expect(await linked(screens[2])).toEqual([ba[0], ba[1]].sort())

  // 4. export, three link cells changed in the file
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: '엑셀 내보내기' }).click()
  const exported = readFileSync((await (await download).path())!)
  const changed = withCells(exported, [3, 4, 5].map((i) => ({ row: code(i), column: '관련 요구사항', text: ba[4] })))

  // 5. import: 관련 요구사항 maps by its header, the preview counts the links, the commit makes them
  await page.getByRole('link', { name: '엑셀 가져오기' }).click()
  await page.getByLabel('엑셀 파일').setInputFiles({ name: '연결 칸.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: changed })
  await page.getByRole('button', { name: '올리기' }).click()
  await page.getByRole('button', { name: '다음' }).click()
  await expect(page.getByRole('combobox', { name: '관련 요구사항 열' })).not.toHaveValue('')
  await page.getByRole('button', { name: '미리보기' }).click()
  await expect(page.getByText('연결 추가 3 · 연결 삭제 6 (빈 연결 칸은 그대로 둡니다)')).toBeVisible()
  await expect(page.getByText('갱신 3')).toBeVisible()
  const preview = page.getByRole('table', { name: '미리보기' })
  await expect(preview.getByRole('row').filter({ hasText: code(3) })).toContainText('연결 추가 1, 연결 삭제 2')
  await shot(page, 'k2-import-preview')
  await page.getByRole('button', { name: '반영' }).click()
  await expect(page.getByRole('status', { name: '반영 결과' })).toContainText('3건 갱신')
  await expect(page.getByRole('status', { name: '반영 결과' })).toContainText('연결 추가 3 · 연결 삭제 6')
  for (const i of [3, 4, 5]) expect(await linked(screens[i])).toEqual([ba[4]])
  expect(await linked(screens[6])).toEqual([ba[0], ba[1]].sort())
})
