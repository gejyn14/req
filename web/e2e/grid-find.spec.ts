import { expect, test, type Locator, type Page } from '@playwright/test'
import { apiAs, loginAs, type ApiClient } from './support'

test.describe.configure({ mode: 'serial' })

interface Item {
  id: number
  name: string | null
}
interface FieldDef {
  key: string
  label: string
  bizId: number | null
}

const COLUMN = '결재 단계'

let ba1: ApiClient
let projectId: number
let mgId: number

test.beforeAll(async () => {
  ba1 = await apiAs('ba1')
  projectId = ((await ba1.get('/api/projects')) as { id: number }[])[0].id
  mgId = ((await ba1.get(`/api/projects/${projectId}/biz`)) as { id: number; code: string }[]).find((b) => b.code === 'MG')!.id
  await dropColumn()
})

test.afterAll(async () => {
  await dropColumn()
})

/** Removes 결재 단계 from 증거금's 화면 template, as an earlier run may have left it. */
async function dropColumn(): Promise<void> {
  const t = (await ba1.get(`/api/projects/${projectId}/templates/SCREEN?biz=${mgId}`)) as { fields: FieldDef[] }
  for (const f of t.fields.filter((x) => x.label === COLUMN && x.bizId === mgId)) {
    await ba1.del(`/api/projects/${projectId}/templates/SCREEN/biz-fields/${f.key}?biz=${mgId}`)
  }
}

const batch = (b: unknown) => ba1.post(`/api/projects/${projectId}/batch`, b) as Promise<{ createdIds: (number | null)[]; rejected: unknown[] }>

/** New 화면 in ba1's 업무 (증거금), moved to the top of the list in the given order (rows 0, 1, …). */
async function createTop(values: Record<string, unknown>[]): Promise<number[]> {
  const r = await batch({ creates: values.map((v) => ({ type: 'SCREEN', values: v })) })
  expect(r.rejected).toEqual([])
  const ids = r.createdIds as number[]
  await batch({ moves: ids.map((id, i) => ({ itemId: id, afterId: i === 0 ? null : ids[i - 1] })) })
  return ids
}

const item = (id: number) => ba1.get(`/api/items/${id}`) as Promise<Item>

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

/** Scrolls the grid right until the column's header is drawn (columns are virtualized). */
async function scrollToHeader(page: Page, grid: Locator, label: string): Promise<Locator> {
  const header = page.getByRole('columnheader', { name: label, exact: true })
  await expect(async () => {
    if (await header.count() === 0) {
      await grid.evaluate((el) => {
        el.scrollLeft = el.scrollLeft + el.clientWidth / 2 >= el.scrollWidth - el.clientWidth ? 0 : el.scrollLeft + el.clientWidth / 2
      })
    }
    expect(await header.count()).toBe(1)
  }).toPass({ timeout: 15000 })
  return header
}

test('Ctrl+H replaces 전표 with 회계전표 in the selected 화면명 cells, and one Ctrl+Z puts them all back', async ({ page }) => {
  const tag = `찾${Date.now()}`
  const names = [`${tag} 전표 입력`, `${tag} 기타 화면`, `${tag} 전표 조회 전표`]
  const ids = await createTop(names.map((name) => ({ name })))
  await loginAs(page, 'ba1')
  await openScreens(page)

  await (await cell(page, 0, '화면명')).click()
  await (await cell(page, 2, '화면명')).click({ modifiers: ['Shift'] })
  await page.keyboard.press('ControlOrMeta+h')
  const bar = page.getByRole('search', { name: '찾기·바꾸기' })
  await expect(bar).toBeVisible()
  await expect(bar.getByText('선택 영역에서')).toBeVisible()
  await bar.getByRole('textbox', { name: '찾기' }).fill('전표')
  await expect(bar.getByRole('status', { name: '찾은 칸' })).toHaveText('2/2') // the active cell (row 2) is the second
  await expect(page.locator('.gcell.found')).toHaveCount(2)
  await bar.getByRole('textbox', { name: '찾기' }).press('Enter')
  await expect(bar.getByRole('status', { name: '찾은 칸' })).toHaveText('1/2')
  await bar.getByRole('textbox', { name: '바꿀 내용' }).fill('회계전표')
  await bar.getByRole('button', { name: '모두 바꾸기' }).click()

  await expect(page.locator('.toast', { hasText: '2칸을 바꿨습니다.' })).toBeVisible()
  await expect(await cell(page, 0, '화면명')).toHaveText(`${tag} 회계전표 입력`)
  await expect(await cell(page, 1, '화면명')).toHaveText(`${tag} 기타 화면`)
  await expect(await cell(page, 2, '화면명')).toHaveText(`${tag} 회계전표 조회 회계전표`)
  await expect.poll(async () => (await item(ids[2])).name).toBe(`${tag} 회계전표 조회 회계전표`)

  await bar.getByRole('textbox', { name: '바꿀 내용' }).press('Escape')
  await expect(bar).toBeHidden()
  await page.keyboard.press('ControlOrMeta+z')
  await expect.poll(async () => Promise.all(ids.map(async (id) => (await item(id)).name))).toEqual(names)
  await expect(await cell(page, 0, '화면명')).toHaveText(names[0])
  await expect(await cell(page, 2, '화면명')).toHaveText(names[2])
})

test('ba1 adds 결재 단계 with 증거금 selected; dev1 in 증거금 sees it without a reload', async ({ browser }) => {
  const a = await (await browser.newContext()).newPage()
  const b = await (await browser.newContext()).newPage()
  await loginAs(a, 'ba1')
  await loginAs(b, 'dev1')
  for (const p of [a, b]) {
    await p.goto('/lists/SCREEN')
    await p.getByRole('combobox', { name: '업무' }).selectOption({ label: '증거금' })
  }
  const gridA = await openScreens(a)
  const gridB = await openScreens(b)
  await expect(b.getByRole('columnheader', { name: COLUMN, exact: true })).toHaveCount(0)

  // dev1 is not offered 열 추가 at all.
  const menuButton = (p: Page) => p.getByRole('button', { name: '화면명 열 메뉴' })
  await b.getByRole('columnheader', { name: '화면명', exact: true }).hover()
  await menuButton(b).click()
  await expect(b.getByRole('menu', { name: '화면명 열' })).toBeVisible()
  await expect(b.getByRole('menuitem', { name: /열 추가/ })).toHaveCount(0)
  await b.keyboard.press('Escape')

  await a.getByRole('columnheader', { name: '화면명', exact: true }).hover()
  await menuButton(a).click()
  await a.getByRole('menuitem', { name: /열 추가/ }).click()
  const dialog = a.getByRole('dialog', { name: '열 추가' })
  await dialog.getByRole('textbox', { name: '이름' }).fill(COLUMN)
  await dialog.getByRole('combobox', { name: '형식' }).selectOption('SELECT')
  await dialog.getByRole('textbox', { name: '선택지' }).fill('기안, 검토, 승인')
  await dialog.getByRole('button', { name: '추가' }).click()
  await expect(dialog).toBeHidden()

  const headerA = await scrollToHeader(a, gridA, COLUMN)
  await expect(headerA.locator('.gbizmark')).toHaveAttribute('title', '증거금 업무에서 추가한 열')
  const headerB = await scrollToHeader(b, gridB, COLUMN)
  await expect(headerB.locator('.gbizmark')).toHaveAttribute('title', '증거금 업무에서 추가한 열')

  // 전체 does not show another 업무's column, and offers 열 추가 only with the reason.
  await a.getByRole('combobox', { name: '업무' }).selectOption({ label: '전체' })
  await expect(a.getByRole('columnheader', { name: COLUMN, exact: true })).toHaveCount(0)
  await a.getByRole('columnheader', { name: '화면명', exact: true }).hover()
  await menuButton(a).click()
  const add = a.getByRole('menuitem', { name: /열 추가/ })
  await expect(add).toHaveAttribute('aria-disabled', 'true')
  await expect(add).toHaveAttribute('title', '업무를 고르면 열을 추가할 수 있습니다.')
  await a.context().close()
  await b.context().close()
})

test('행 높이 맞춤 makes a row as tall as its text, shown whole, and the list keeps it', async ({ page }) => {
  const tag = `줄${Date.now()}`
  const long = `${tag} ${'아주 긴 화면 이름 '.repeat(8).trim()}`
  await createTop([{ name: long }])
  await loginAs(page, 'ba1')
  await openScreens(page)

  const name = await cell(page, 0, '화면명')
  await expect(name).toHaveText(long)
  expect(Math.round((await name.boundingBox())!.height)).toBe(32)
  const toggle = page.getByRole('button', { name: '행 높이 맞춤', exact: true })
  await expect(toggle).toHaveAttribute('aria-pressed', 'false')
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(async () => Math.round((await name.boundingBox())!.height)).toBeGreaterThan(32)
  const text = name.locator('.gtx')
  expect(await text.evaluate((el) => el.scrollHeight <= el.clientHeight + 1), 'the whole name shows').toBe(true)
  expect(await text.evaluate((el) => el.getBoundingClientRect().bottom <= el.parentElement!.getBoundingClientRect().bottom + 1)).toBe(true)

  await page.reload()
  await expect(page.getByRole('button', { name: '행 높이 맞춤', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(async () => Math.round((await (await cell(page, 0, '화면명')).boundingBox())!.height)).toBeGreaterThan(32)
})
