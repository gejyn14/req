import { expect, test, type Browser, type Locator, type Page } from '@playwright/test'
import { apiAs, loginAs, type ApiClient } from './support'

test.describe.configure({ mode: 'serial' })

interface Row {
  id: number
  code: string
  name: string
  fields: Record<string, unknown>
}

let admin: ApiClient
let ba1: ApiClient
let projectId: number
/** An 업무 of this run with ba1 and ba2 in it. */
let here: { id: number; name: string }
let screen: { id: number; code: string }
const before = new Map<number, number[]>()
const t = Date.now()

test.beforeAll(async () => {
  admin = await apiAs('admin')
  ba1 = await apiAs('ba1')
  const ba2 = await apiAs('ba2')
  projectId = ((await ba1.get('/api/projects')) as { id: number }[])[0].id
  here = (await admin.post(`/api/admin/projects/${projectId}/biz`, { code: `D${t}`, name: `화면 그림 ${t}` })) as { id: number; name: string }
  const userBiz = (await admin.get(`/api/admin/projects/${projectId}/user-biz`)) as Record<string, number[]>
  for (const who of [ba1, ba2]) {
    const id = ((await who.get('/api/auth/me')) as { id: number }).id
    before.set(id, userBiz[String(id)] ?? [])
    await admin.put(`/api/admin/users/${id}/biz`, { bizIds: [...before.get(id)!, here.id] })
  }
  const r = (await ba1.post(`/api/projects/${projectId}/batch`, { creates: [{ type: 'SCREEN', values: { name: `주문 등록 화면 ${t}`, biz: here.id } }] })) as {
    createdIds: number[]; rejected: unknown[]
  }
  expect(r.rejected).toEqual([])
  const id = r.createdIds[0]
  screen = { id, code: ((await ba1.get(`/api/items/${id}`)) as { code: string }).code }
})

test.afterAll(async () => {
  for (const [id, bizIds] of before) await admin.put(`/api/admin/users/${id}/biz`, { bizIds })
})

async function person(browser: Browser, login: string): Promise<Page> {
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage()
  await loginAs(page, login)
  return page
}

const rowsNow = async () => ((await ba1.get(`/api/projects/${projectId}/items?type=SCREEN_IO&parent=${screen.id}`)) as { items: Row[] }).items
const region = (page: Page) => page.getByRole('region', { name: '화면 그림' })
const widget = (page: Page, name: string) =>
  region(page).locator('.react-flow__node').filter({ has: page.locator('.dw-label', { hasText: new RegExp(`^${name}$`) }) })
const freeOf = (page: Page, kind: string) => region(page).locator('.react-flow__node').filter({ has: page.locator(`.dw[data-kind="${kind}"]`) })

async function openDrawing(page: Page) {
  await page.goto(`/items/${screen.id}?tab=drawing`)
  await expect(page.getByRole('tab', { name: '그림' })).toHaveAttribute('aria-selected', 'true')
  await expect(region(page)).toBeVisible()
  await expect(page.locator('.drawtab .docstatus')).toHaveText('저장됨')
}

async function center(l: Locator): Promise<{ x: number; y: number }> {
  const b = (await l.boundingBox())!
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 }
}

async function cell(grid: Locator, row: number, label: string): Promise<Locator> {
  const key = await grid.getByRole('columnheader', { name: label, exact: true }).first().getAttribute('data-col')
  return grid.locator(`[role=gridcell][data-r="${row}"][data-col="${key}"]`).first()
}

/** Every box of the drawing as this page shows it: where, and how big. */
const frames = (page: Page) => region(page).locator('.react-flow__node').evaluateAll((els) =>
  els.map((e) => {
    const s = (e as HTMLElement).style
    return `${e.getAttribute('data-id')} ${s.transform.replace(/\s/g, '')} ${s.width} ${s.height}`
  }).sort())

async function drag(page: Page, from: { x: number; y: number }, by: { x: number; y: number }) {
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(from.x + by.x / 2, from.y + by.y / 2, { steps: 5 })
  await page.mouse.move(from.x + by.x, from.y + by.y, { steps: 5 })
  await page.mouse.up()
}

async function moveAndResize(page: Page, move: Locator, resize: Locator, by: { x: number; y: number }) {
  await drag(page, await center(move.locator('.dw')), by)
  await resize.locator('.dw').click()
  await drag(page, await center(resize.locator('.cbox-rhandle.bottom.right')), { x: 60, y: 30 })
}

test('ba1 draws a 화면, ba2 renames and marks one in the IO list, ba1 sees it live; both move and resize at once and end the same; the 화면설계서 shows the drawing', async ({ browser }, info) => {
  // 1. ba1 draws three inputs, a button and a table: each input is a new IO 항목 of the 화면
  const a = await person(browser, 'ba1')
  await openDrawing(a)
  const palette = a.getByRole('complementary', { name: '그림 요소' })
  const place = async (kind: string, x: number, y: number) =>
    palette.getByRole('button', { name: kind, exact: true }).dragTo(region(a), { targetPosition: { x, y } })
  const canvasAt = (await region(a).boundingBox())!
  for (const [i, y] of [60, 120, 180].entries()) {
    await place('입력칸', 60, y)
    await expect(widget(a, `입력칸 ${i + 1}`)).toBeVisible()
  }
  // the first element of an empty drawing lands where it was let go (to the grid), and the view stays put
  const first = (await widget(a, '입력칸 1').boundingBox())!
  expect(Math.abs(first.x - (canvasAt.x + 60))).toBeLessThanOrEqual(10)
  expect(Math.abs(first.y - (canvasAt.y + 60))).toBeLessThanOrEqual(10)
  await place('버튼', 60, 250)
  await place('표', 340, 60)
  await expect(freeOf(a, 'button')).toBeVisible()
  await expect(freeOf(a, 'table')).toBeVisible()
  await expect(region(a).locator('.react-flow__node')).toHaveCount(5)
  const made = await rowsNow()
  expect(made.map((r) => [r.name, r.fields.io]).sort()).toEqual([['입력칸 1', '입력'], ['입력칸 2', '입력'], ['입력칸 3', '입력']])
  await expect(palette.getByText('모두 그림에 있습니다.')).toBeVisible()

  await a.locator('.drawtab .docbar').getByRole('button', { name: '전체 보기' }).click()
  await widget(a, '입력칸 1').locator('.dw').click()
  const side = a.getByRole('complementary', { name: '고른 요소' })
  await expect(side.getByLabel('항목명')).toHaveValue('입력칸 1')
  await a.screenshot({ path: info.outputPath('screen-drawing-1440.png') })

  // 2. ba2 sees the three rows in the 화면's IO list, renames one and marks it 필수
  const b = await person(browser, 'ba2')
  await b.goto(`/lists/SCREEN_IO?biz=${here.id}&parent=${screen.id}`)
  const grid = b.getByRole('grid', { name: '화면 IO 항목' })
  await expect(grid).toBeVisible()
  for (const n of ['입력칸 1', '입력칸 2', '입력칸 3']) await expect(grid.getByText(n, { exact: true })).toBeVisible()
  let r = 0
  while ((await (await cell(grid, r, '항목명')).textContent()) !== '입력칸 1') r++
  await (await cell(grid, r, '항목명')).click()
  await b.keyboard.type('주문번호')
  await b.keyboard.press('Enter')
  await expect(await cell(grid, r, '항목명')).toHaveText('주문번호')
  await (await cell(grid, r, '필수')).click()
  await b.keyboard.type('예')
  await b.keyboard.press('Enter')
  await expect(await cell(grid, r, '필수')).toHaveText('예')

  // 3. ba1 sees both on the drawing and in the side form, without a reload
  await expect(widget(a, '주문번호')).toBeVisible()
  await expect(widget(a, '주문번호').locator('.dw-must')).toBeVisible()
  await expect(side.getByLabel('항목명')).toHaveValue('주문번호')

  // 4. both move and resize at once, and see the same drawing after
  await openDrawing(b)
  await expect(region(b).locator('.react-flow__node')).toHaveCount(5)
  await Promise.all([
    moveAndResize(a, widget(a, '입력칸 2'), freeOf(a, 'table'), { x: 120, y: 40 }),
    moveAndResize(b, freeOf(b, 'button'), widget(b, '입력칸 3'), { x: 200, y: 60 }),
  ])
  await Promise.all([
    drag(a, await center(widget(a, '주문번호').locator('.dw')), { x: 40, y: 120 }),
    drag(b, await center(widget(b, '주문번호').locator('.dw')), { x: 300, y: -20 }),
  ])
  await expect.poll(async () => JSON.stringify(await frames(a)) === JSON.stringify(await frames(b)), { timeout: 5_000 }).toBe(true)
  const end = await frames(a)
  expect(end).toHaveLength(5)
  expect(await b.locator('.drawtab .docstatus').textContent()).toBe('저장됨')
  await b.context().close()

  // 5. the 화면설계서: the drawing as a block, read-only and live; a click opens the 그림 tab
  await a.getByRole('tab', { name: '문서' }).click()
  await expect(a.locator('.docstatus')).toHaveText('저장됨')
  const body = a.getByRole('textbox', { name: '문서' })
  await body.click()
  await a.keyboard.type('주문을 등록하는 화면입니다.')
  await a.getByRole('button', { name: '화면 그림 넣기' }).click()
  const block = body.locator('[data-type="screenDrawing"]')
  await expect(block.locator('.dwat')).toHaveCount(5)
  await expect(block.locator('.dw-label', { hasText: /^주문번호$/ })).toBeVisible()
  await expect(block.locator('.dw-must')).toHaveCount(1)
  await expect(block.getByText(`${screen.code} 화면 그림 · 요소 5개`)).toBeVisible()
  await ba1.post(`/api/projects/${projectId}/batch`, { edits: [{ itemId: made.find((m) => m.name === '입력칸 2')!.id, field: 'name', value: '주문일자' }] })
  await expect(block.locator('.dw-label', { hasText: /^주문일자$/ })).toBeVisible()
  await body.locator('p', { hasText: '주문을 등록' }).click()
  await a.screenshot({ path: info.outputPath('screen-drawing-doc-1440.png') })

  await expect(block.getByRole('link', { name: '그림 탭에서 열기' })).toHaveAttribute('href', `/items/${screen.id}?tab=drawing`)
  await block.locator('.dwstage').click()
  await expect(a).toHaveURL(new RegExp(`/items/${screen.id}\\?tab=drawing$`))
  await expect(a.getByRole('tab', { name: '그림' })).toHaveAttribute('aria-selected', 'true')
  await expect(widget(a, '주문일자')).toBeVisible()
  expect(await frames(a)).toEqual(end)
  await a.context().close()
})

test('그림 in the 화면 list\'s drawer opens the item page on 그림; ba1 types in 문서 while ba2 moves widgets in 그림, and search finds ba1\'s words with both still on the page', async ({ browser }) => {
  const a = await person(browser, 'ba1')
  const b = await person(browser, 'ba2')
  await openDrawing(b)

  await a.goto(`/lists/SCREEN?biz=${here.id}`)
  const list = a.getByRole('grid', { name: '화면' })
  await (await cell(list, 0, '화면명')).click()
  await a.keyboard.press('ControlOrMeta+Enter')
  const drawer = a.getByRole('complementary', { name: '항목 상세' })
  await expect(drawer.locator('.tcode')).toHaveText(screen.code)
  await drawer.getByRole('tab', { name: '그림' }).click()
  await expect(a).toHaveURL(new RegExp(`/items/${screen.id}\\?tab=drawing$`))
  await expect(a.getByRole('tab', { name: '그림' })).toHaveAttribute('aria-selected', 'true')
  await expect(region(a)).toBeVisible()

  await a.getByRole('tab', { name: '문서' }).click()
  await expect(a.locator('.docstatus')).toHaveText('저장됨')
  const body = a.getByRole('textbox', { name: '문서' })
  await body.locator('p', { hasText: '주문을 등록' }).click()
  await a.keyboard.press('End')

  const word = `그림중${t}`
  await a.keyboard.type(` ${word.slice(0, 4)}`)
  await drag(b, await center(widget(b, '주문번호').locator('.dw')), { x: 30, y: 20 })
  await a.keyboard.type(word.slice(4))
  await expect(a.locator('.docstatus')).toHaveText('저장됨')
  // ba2 writes last: the server asks the 그림 tab for the readable copy
  await drag(b, await center(widget(b, '주문일자').locator('.dw')), { x: 20, y: 30 })
  await expect(b.locator('.drawtab .docstatus')).toHaveText('저장됨')
  const wrote = Date.now()
  await expect.poll(async () => ((await ba1.get(`/api/projects/${projectId}/documents/search?q=${encodeURIComponent(word)}`)) as unknown[]).length,
    { timeout: 15_000 }).toBe(1)
  const found = Date.now() - wrote
  test.info().annotations.push({ type: 'search', description: `found ${found} ms after ba2's last move` })
  expect(found).toBeLessThan(10_000)
  await expect(body).toContainText(word)
  await expect(region(b)).toBeVisible()
  await b.context().close()
  await a.context().close()
})
