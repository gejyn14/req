import { expect, test, type Locator, type Page } from '@playwright/test'
import { apiAs, loginAs, type ApiClient } from './support'

test.describe.configure({ mode: 'serial' })

let ba1: ApiClient
let projectId: number

test.beforeAll(async () => {
  ba1 = await apiAs('ba1')
  projectId = ((await ba1.get('/api/projects')) as { id: number }[])[0].id
})

/** A new 화면 in ba1's 업무 (증거금), moved to the top of the list: row 0. */
async function topScreen(name: string): Promise<number> {
  const r = (await ba1.post(`/api/projects/${projectId}/batch`, { creates: [{ type: 'SCREEN', values: { name } }] })) as {
    createdIds: (number | null)[]
    rejected: unknown[]
  }
  expect(r.rejected).toEqual([])
  const id = r.createdIds[0]!
  await ba1.post(`/api/projects/${projectId}/batch`, { moves: [{ itemId: id, afterId: null }] })
  return id
}

async function openScreens(page: Page): Promise<Locator> {
  await page.goto('/lists/SCREEN')
  await expect(page.locator('section.listpage[data-live="true"]')).toBeVisible()
  const grid = page.getByRole('grid', { name: '화면' })
  await expect(grid).toBeVisible()
  return grid
}

async function cell(page: Page | Locator, row: number, label: string): Promise<Locator> {
  const key = await page.getByRole('columnheader', { name: label, exact: true }).first().getAttribute('data-col')
  return page.locator(`[role=gridcell][data-r="${row}"][data-col="${key}"]`).first()
}

test('ba1 comments on a cell with Shift+F2, mentioning dev1; dev1 sees the corner mark and the thread, live', async ({ browser }) => {
  const name = `댓글 화면 ${Date.now()}`
  await topScreen(name)
  const a = await (await browser.newContext()).newPage()
  const b = await (await browser.newContext()).newPage()
  await loginAs(a, 'ba1')
  await loginAs(b, 'dev1')
  await openScreens(a)
  await openScreens(b)
  const seenByB = await cell(b, 0, '화면명')
  await expect(seenByB).toHaveText(name)
  await expect(seenByB).not.toHaveClass(/hascmt/)

  // ba1: Shift+F2 on the cell opens the drawer on 댓글 with a composer anchored to it, focused; a 화면 has a document,
  // and still the list stays.
  await (await cell(a, 0, '화면명')).click()
  await a.keyboard.press('Shift+F2')
  const drawer = a.getByRole('complementary', { name: '항목 상세' })
  await expect(drawer.getByRole('tab', { name: '댓글' })).toHaveAttribute('aria-selected', 'true')
  await expect(a).toHaveURL(/\/lists\/SCREEN$/)
  await expect(a.getByRole('grid', { name: '화면' })).toBeVisible()
  const box = drawer.getByRole('textbox', { name: '새 댓글' })
  await expect(box).toBeFocused()
  await expect(drawer.getByLabel('댓글 대상')).toHaveValue('name')
  await a.keyboard.type('화면명 확인 부탁드립니다 @박')
  const pick = drawer.getByRole('listbox', { name: '사용자 선택' })
  await expect(pick.getByRole('option', { name: /박개발/ })).toBeVisible()
  await a.keyboard.press('Enter')
  await expect(box).toHaveValue(/@\[박개발\]\(user:\d+\) $/)
  await a.keyboard.press('ControlOrMeta+Enter')
  const threadA = drawer.getByRole('article', { name: '댓글 스레드 · 화면명' })
  await expect(threadA).toContainText('화면명 확인 부탁드립니다')
  await expect(threadA.locator('.mention')).toHaveText('@박개발')

  // dev1: the corner mark and the row's count arrive without a reload.
  await expect(seenByB).toHaveClass(/hascmt/, { timeout: 2000 })
  await expect(b.locator('[role=rowheader][data-rh="0"] .grncmt')).toHaveText('1')

  // dev1: the list's 댓글 panel, 나를 언급; picking the thread selects the cell and opens the drawer on 댓글.
  await b.getByRole('button', { name: '댓글', exact: true }).click()
  const panel = b.getByRole('complementary', { name: '댓글' })
  await panel.getByRole('tab', { name: '나를 언급' }).click()
  await panel.getByRole('button', { name: new RegExp(name) }).click()
  const drawerB = b.getByRole('complementary', { name: '항목 상세' })
  await expect(drawerB.getByRole('tab', { name: /댓글/ })).toHaveAttribute('aria-selected', 'true')
  const threadB = drawerB.getByRole('article', { name: '댓글 스레드 · 화면명' })
  await expect(threadB).toContainText('화면명 확인 부탁드립니다')
  await expect(threadB.locator('.mention')).toHaveText('@박개발')
  await expect(b.getByRole('grid', { name: '화면' })).toHaveAttribute('data-active', '0:name')
  await expect(b).toHaveURL(/\/lists\/SCREEN$/)

  // dev1 replies; ba1 sees the reply live; ba1 (who started it) resolves, and the mark goes for dev1.
  await threadB.getByRole('button', { name: '답글' }).click()
  await b.keyboard.type('확인했습니다')
  await b.keyboard.press('ControlOrMeta+Enter')
  await expect(threadB).toContainText('확인했습니다')
  await expect(threadA).toContainText('확인했습니다', { timeout: 2000 })
  await threadA.getByRole('button', { name: '해결' }).click()
  await expect(seenByB).not.toHaveClass(/hascmt/, { timeout: 2000 })
  await expect(b.locator('[role=rowheader][data-rh="0"] .grncmt')).toHaveCount(0)
})

test('Shift+F2 on the row number starts a row thread in the drawer; Esc closes the composer, not the drawer', async ({ page }) => {
  await topScreen(`행 댓글 ${Date.now()}`)
  await loginAs(page, 'ba1')
  const grid = await openScreens(page)
  await grid.locator('[role=rowheader][data-rh="0"]').click()
  await page.keyboard.press('Shift+F2')
  const drawer = page.getByRole('complementary', { name: '항목 상세' })
  await expect(drawer.getByLabel('댓글 대상')).toHaveValue('')
  await expect(drawer.getByRole('textbox', { name: '새 댓글' })).toBeFocused()
  await expect(page).toHaveURL(/\/lists\/SCREEN$/)
  await page.keyboard.type('행 전체에 대한 의견')
  await page.keyboard.press('ControlOrMeta+Enter')
  await expect(drawer.getByRole('article', { name: '댓글 스레드 · 행 전체' })).toContainText('행 전체에 대한 의견')
  await expect(grid.locator('[role=rowheader][data-rh="0"] .grncmt')).toHaveText('1')

  await drawer.getByRole('button', { name: '댓글 쓰기' }).click()
  await expect(drawer.getByRole('textbox', { name: '새 댓글' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(drawer.getByRole('textbox', { name: '새 댓글' })).toHaveCount(0)
  await expect(drawer).toBeVisible()
})

test('a 화면 IO 항목\'s comments mark its cells in the 화면\'s 하위 항목 grid, live; Shift+F2 there opens that row\'s 댓글', async ({ page }) => {
  const code = `CMP${Date.now()}`
  const parent = await topScreen(`하위 댓글 ${code}`)
  const made = (await ba1.post(`/api/projects/${projectId}/batch`, {
    creates: [{ type: 'SCREEN_IO', parentId: parent, values: { code: 'ACCT_NO', name: '계좌번호' } }],
  })) as { createdIds: (number | null)[]; rejected: unknown[] }
  expect(made.rejected).toEqual([])
  const child = made.createdIds[0]!
  await ba1.post(`/api/items/${child}/comments`, { field: 'name', body: '항목명 확인 부탁드립니다' })

  await loginAs(page, 'dev1')
  await openScreens(page)
  await (await cell(page, 0, '화면명')).click()
  await page.keyboard.press('ControlOrMeta+Enter')
  const drawer = page.getByRole('region', { name: '항목 상세' })
  await drawer.getByRole('tab', { name: '하위 항목' }).click()
  const grid = drawer.getByRole('grid', { name: '화면 IO 항목' })
  const name = await cell(grid, 0, '항목명')
  await expect(name).toHaveText('계좌번호')
  await expect(name).toHaveClass(/hascmt/)
  await expect(grid.locator('[role=rowheader][data-rh="0"] .grncmt')).toHaveText('1')
  // Another user's comment on the child arrives through the parent's child list.
  const childCode = await cell(grid, 0, '항목ID')
  await expect(childCode).not.toHaveClass(/hascmt/)
  await ba1.post(`/api/items/${child}/comments`, { field: 'code', body: '항목ID 규칙 확인' })
  await expect(childCode).toHaveClass(/hascmt/, { timeout: 2000 })
  await expect(grid.locator('[role=rowheader][data-rh="0"] .grncmt')).toHaveText('2')

  // Shift+F2 on the child's cell: the page shows that child on 댓글, the composer on its cell.
  await name.click()
  await page.keyboard.press('Shift+F2')
  await expect(drawer.getByRole('heading', { level: 3 })).toContainText('ACCT_NO')
  await expect(drawer.getByRole('tab', { name: /댓글/ })).toHaveAttribute('aria-selected', 'true')
  await expect(drawer.getByRole('textbox', { name: '새 댓글' })).toBeFocused()
  await expect(drawer.getByLabel('댓글 대상')).toHaveValue('name')
  await expect(drawer.getByRole('article', { name: '댓글 스레드 · 항목명' })).toContainText('항목명 확인 부탁드립니다')
})
