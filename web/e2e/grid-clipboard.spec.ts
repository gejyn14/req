import { expect, test, type Locator, type Page } from '@playwright/test'
import { apiAs, ensureTwoSystems, loginAs, type ApiClient } from './support'

test.describe.configure({ mode: 'serial' })

interface Item {
  id: number
  code: string | null
  name: string | null
  ownerId: number | null
  systemId: number | null
  fields: Record<string, unknown>
}

let ba1: ApiClient
let projectId: number

test.beforeAll(async () => {
  ba1 = await apiAs('ba1')
  projectId = ((await ba1.get('/api/projects')) as { id: number }[])[0].id
  await ensureTwoSystems(projectId)
})

const batch = (b: unknown) => ba1.post(`/api/projects/${projectId}/batch`, b) as Promise<{ createdIds: (number | null)[]; rejected: unknown[] }>

/** New items of a type in ba1's 업무; `top` moves them to the top of the list in the given order (rows 0, 1, …). */
async function create(type: string, values: Record<string, unknown>[], top = false): Promise<number[]> {
  const r = await batch({ creates: values.map((v) => ({ type, values: v })) })
  expect(r.rejected).toEqual([])
  const ids = r.createdIds as number[]
  if (top) await batch({ moves: ids.map((id, i) => ({ itemId: id, afterId: i === 0 ? null : ids[i - 1] })) })
  return ids
}

const item = (id: number) => ba1.get(`/api/items/${id}`) as Promise<Item>
const live = async (type: string) => ((await ba1.get(`/api/projects/${projectId}/items?type=${type}`)) as { items: Item[] }).items

async function openList(page: Page, type: string, label: string): Promise<Locator> {
  await page.goto(`/lists/${type}`)
  await expect(page.locator('section.listpage[data-live="true"]')).toBeVisible()
  const grid = page.getByRole('grid', { name: label })
  await expect(grid).toBeVisible()
  return grid
}

async function cell(page: Page, row: number, label: string): Promise<Locator> {
  const key = await page.getByRole('columnheader', { name: label, exact: true }).getAttribute('data-col')
  return page.locator(`[role=gridcell][data-r="${row}"][data-col="${key}"]`)
}

const sink = (page: Page) => page.getByRole('textbox', { name: '셀 입력' })

/** What Excel puts on the clipboard, pasted into the grid the way the browser does it. */
async function paste(page: Page, text: string): Promise<void> {
  await sink(page).evaluate((el, t) => {
    const data = new DataTransfer()
    data.setData('text/plain', t)
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  }, text)
}

/** The grid's copy of the selection: the text/plain it puts on the copy event. */
async function copy(page: Page): Promise<string> {
  return sink(page).evaluate((el) => {
    const data = new DataTransfer()
    el.dispatchEvent(new ClipboardEvent('copy', { clipboardData: data, bubbles: true, cancelable: true }))
    return data.getData('text/plain')
  })
}

async function centre(l: Locator): Promise<{ x: number; y: number }> {
  const b = (await l.boundingBox())!
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 }
}

test('paste three rows from Excel including a Korean date', async ({ page }) => {
  const tag = `붙${Date.now()}`
  // The last two rows of the list; the third pasted row goes past the end and is created.
  const [a, b] = await create('BIZ_REQ', [{ name: `${tag} 원래A` }, { name: `${tag} 원래B` }])
  await loginAs(page, 'ba1')
  const grid = await openList(page, 'BIZ_REQ', '현업 요구사항')
  await grid.evaluate((el) => (el.scrollTop = el.scrollHeight))
  const lastRow = async () => page.locator('[role=gridcell][data-col="name"]').last().getAttribute('data-r').then(Number)
  await expect.poll(async () => (await cell(page, await lastRow(), '요구사항명')).textContent()).toBe(`${tag} 원래B`)
  const first = (await lastRow()) - 1
  await (await cell(page, first, '요구사항명')).click()

  // 요구사항명, 업무, 현행 시스템, 담당자, 상태, 요구 내용, 요청 부서, 희망 일자 as copied from a sheet.
  const rows = ['A', 'B', 'C'].map((x, i) => `${tag}${x}\t증거금\t\t\t작성중\t내용 ${x}\t재무팀\t2026. 11. ${24 + i}.`)
  await paste(page, `${rows.join('\r\n')}\r\n`)

  await expect(await cell(page, first, '희망 일자')).toHaveText('2026-11-24')
  await expect(await cell(page, first + 2, '요구사항명')).toHaveText(`${tag}C`)
  await expect(await cell(page, first + 2, '희망 일자')).toHaveText('2026-11-26')
  await expect.poll(async () => (await item(a)).fields.desired_date).toBe('2026-11-24')
  expect((await item(a)).name).toBe(`${tag}A`)
  // a requirement body is rich text: pasted text becomes a paragraph, its text what was pasted
  expect((await item(b)).fields).toMatchObject({ desired_date: '2026-11-25', content: { text: '내용 B' }, requester_dept: '재무팀' })
  const created = (await live('BIZ_REQ')).find((i) => i.name === `${tag}C`)
  expect(created?.fields).toMatchObject({ desired_date: '2026-11-26', content: { text: '내용 C' } })
})

test('Ctrl+D fills down and Ctrl+Z undoes it in one step', async ({ page }) => {
  const tag = `채움${Date.now()}`
  const ids = await create('SCREEN', [{ name: `${tag} 위` }, { name: `${tag} 둘` }, { name: `${tag} 셋` }], true)
  await loginAs(page, 'ba1')
  await openList(page, 'SCREEN', '화면')
  await (await cell(page, 0, '화면명')).click()
  await (await cell(page, 2, '화면명')).click({ modifiers: ['Shift'] })
  await page.keyboard.press('ControlOrMeta+d')
  await expect(await cell(page, 2, '화면명')).toHaveText(`${tag} 위`)
  await expect.poll(async () => (await item(ids[2])).name).toBe(`${tag} 위`)

  await page.keyboard.press('ControlOrMeta+z')
  await expect(await cell(page, 1, '화면명')).toHaveText(`${tag} 둘`)
  await expect(await cell(page, 2, '화면명')).toHaveText(`${tag} 셋`)
  await expect.poll(async () => [(await item(ids[1])).name, (await item(ids[2])).name]).toEqual([`${tag} 둘`, `${tag} 셋`])
})

test('dragging the fill handle continues AC0110 to AC0113 and one Ctrl+Z undoes it', async ({ page }) => {
  const prefix = `F${Date.now()}-AC`
  const ids = await create('SCREEN', [{ code: `${prefix}0110` }, {}, {}, {}].map((v, i) => ({ ...v, name: `핸들 ${i}` })), true)
  const before = await Promise.all(ids.map(async (id) => (await item(id)).code))
  await loginAs(page, 'ba1')
  await openList(page, 'SCREEN', '화면')
  await (await cell(page, 0, '화면ID')).click()

  const from = await centre(page.getByTestId('fill-handle'))
  const to = await centre(await cell(page, 3, '화면ID'))
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(to.x, to.y, { steps: 8 })
  await expect(page.locator('.gfill-target')).toBeVisible() // the dashed outline of what will be filled
  await page.mouse.up()

  await expect(await cell(page, 3, '화면ID')).toHaveText(`${prefix}0113`)
  await expect.poll(async () => Promise.all(ids.map(async (id) => (await item(id)).code)))
    .toEqual([`${prefix}0110`, `${prefix}0111`, `${prefix}0112`, `${prefix}0113`])

  await page.keyboard.press('ControlOrMeta+z')
  await expect(await cell(page, 3, '화면ID')).toHaveText(before[3] ?? '')
  await expect.poll(async () => Promise.all(ids.map(async (id) => (await item(id)).code))).toEqual(before)
})

test('Ctrl+- from a cell deletes nothing; on two rows picked by their numbers it asks, deletes them, and Ctrl+Z brings them back', async ({ page }) => {
  const tag = `삭제${Date.now()}`
  const ids = await create('SCREEN', [{ name: `${tag} 하나` }, { name: `${tag} 둘` }, { name: `${tag} 남음` }], true)
  await loginAs(page, 'ba1')
  await openList(page, 'SCREEN', '화면')
  await (await cell(page, 0, '화면명')).click()
  await page.keyboard.press('ControlOrMeta+-')
  await expect(await cell(page, 0, '화면명')).toHaveText(`${tag} 하나`)

  await page.locator('[role=rowheader][data-rh="0"]').click()
  await page.locator('[role=rowheader][data-rh="1"]').click({ modifiers: ['Shift'] })
  await page.keyboard.press('ControlOrMeta+-')
  const ask = page.getByRole('alertdialog', { name: '2건을 휴지통으로 옮길까요?' })
  await expect(ask).toBeVisible()
  await expect(await cell(page, 0, '화면명')).toHaveText(`${tag} 하나`)
  await ask.getByRole('button', { name: '휴지통으로' }).click()
  await expect(page.getByText('2건을 휴지통으로 옮겼습니다.')).toBeVisible()
  await expect(await cell(page, 0, '화면명')).toHaveText(`${tag} 남음`)
  await expect.poll(async () => (await live('SCREEN')).filter((i) => ids.includes(i.id)).map((i) => i.id)).toEqual([ids[2]])

  await page.keyboard.press('ControlOrMeta+z')
  await expect(await cell(page, 0, '화면명')).toHaveText(`${tag} 하나`)
  await expect(await cell(page, 1, '화면명')).toHaveText(`${tag} 둘`)
  await expect.poll(async () => (await live('SCREEN')).filter((i) => ids.includes(i.id)).length).toBe(3)
})

test('dragging row 3 above row 1 reorders the list and stays so after a reload', async ({ page }) => {
  const tag = `순서${Date.now()}`
  await create('SCREEN', [{ name: `${tag} 1` }, { name: `${tag} 2` }, { name: `${tag} 3` }], true)
  await loginAs(page, 'ba1')
  const grid = await openList(page, 'SCREEN', '화면')
  const header = (r: number) => grid.locator(`[role=rowheader][data-rh="${r}"]`)
  await header(2).click() // selects row 3
  const from = await centre(header(2))
  const top = (await header(0).boundingBox())!
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(from.x, top.y + 2, { steps: 8 })
  await expect(page.locator('.growdrop')).toBeVisible() // where the row will land
  await page.mouse.up()

  const names = async () => Promise.all([0, 1, 2].map(async (r) => (await cell(page, r, '화면명')).textContent()))
  await expect.poll(names).toEqual([`${tag} 3`, `${tag} 1`, `${tag} 2`])
  await page.reload()
  await openList(page, 'SCREEN', '화면')
  await expect.poll(names).toEqual([`${tag} 3`, `${tag} 1`, `${tag} 2`])
})

test('a copied 담당자 and 현행 시스템 paste back as the same user and system', async ({ page }) => {
  const tag = `복사${Date.now()}`
  const [src, dst] = await create('SCREEN', [{ name: `${tag} 원본`, owner: 'ba1', system: 'WINGS+' }, { name: `${tag} 대상` }], true)
  await loginAs(page, 'ba1')
  await openList(page, 'SCREEN', '화면')
  await expect(await cell(page, 0, '담당자')).toHaveText('김민준')
  await (await cell(page, 0, '현행 시스템')).click()
  await (await cell(page, 0, '담당자')).click({ modifiers: ['Shift'] })
  const text = await copy(page)
  expect(text).toMatch(/^WINGS\+\t[^\t]*\t김민준$/) // 현행 시스템, 구분, 담당자 as shown
  await (await cell(page, 1, '현행 시스템')).click()
  await paste(page, text)
  await expect(await cell(page, 1, '담당자')).toHaveText('김민준')
  const s = await item(src)
  await expect.poll(async () => { const d = await item(dst); return [d.ownerId, d.systemId] }).toEqual([s.ownerId, s.systemId])
})
