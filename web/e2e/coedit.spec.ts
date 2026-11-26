import { expect, test, type Browser, type Page, type WebSocketRoute } from '@playwright/test'
import { apiAs, loginAs, type ApiClient } from './support'

test.describe.configure({ mode: 'serial' })

let ba1: ApiClient
let admin: ApiClient
let projectId: number
let mgId: number
let ba2Id: number
let ba2Biz: number[]

// ba2 works in 회계 (AC); for one 화면 of 증거금 (MG) both BAs may write, so ba2 gets MG too while this file runs.
test.beforeAll(async () => {
  ba1 = await apiAs('ba1')
  admin = await apiAs('admin')
  projectId = ((await ba1.get('/api/projects')) as { id: number }[])[0].id
  mgId = ((await ba1.get(`/api/projects/${projectId}/biz`)) as { id: number; code: string }[]).find((b) => b.code === 'MG')!.id
  ba2Id = ((await (await apiAs('ba2')).get('/api/auth/me')) as { id: number }).id
  ba2Biz = ((await admin.get(`/api/admin/projects/${projectId}/user-biz`)) as Record<string, number[]>)[String(ba2Id)] ?? []
  await admin.put(`/api/admin/users/${ba2Id}/biz`, { bizIds: [...new Set([...ba2Biz, mgId])] })
})

test.afterAll(async () => {
  await admin.put(`/api/admin/users/${ba2Id}/biz`, { bizIds: ba2Biz })
})

async function screen(name: string): Promise<{ id: number; code: string }> {
  const r = (await ba1.post(`/api/projects/${projectId}/batch`, { creates: [{ type: 'SCREEN', values: { name, biz: mgId } }] })) as {
    createdIds: number[]; rejected: unknown[]
  }
  expect(r.rejected).toEqual([])
  const id = r.createdIds[0]
  const item = (await ba1.get(`/api/items/${id}`)) as { code: string }
  return { id, code: item.code }
}

async function person(browser: Browser, login: string): Promise<Page> {
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage()
  await loginAs(page, login)
  return page
}

async function openDocument(page: Page, id: number) {
  await page.goto(`/items/${id}`)
  await page.getByRole('tab', { name: '문서' }).click()
  await expect(page.locator('.docstatus')).toHaveText('저장됨')
}

const body = (page: Page) => page.getByRole('textbox', { name: '문서' })
const paragraph = (page: Page, i: number) => body(page).locator('p').nth(i)

/** The `i`-th paragraph's text without the others' carets, whose name tags sit inside it. */
const textOf = (page: Page, i: number) => expect.poll(() => paragraph(page, i).evaluate((el) => {
  const copy = el.cloneNode(true) as HTMLElement
  copy.querySelectorAll('.collaboration-carets__caret').forEach((c) => c.remove())
  return copy.textContent
}))

/** Puts the caret at the end of the `i`-th paragraph. */
async function endOf(page: Page, i: number) {
  await paragraph(page, i).click()
  await page.keyboard.press('End')
}

test('two BAs write in one 화면 document at once, see each other\'s caret, survive a lost connection and a reload, and search finds it', async ({ browser }) => {
  const { id, code } = await screen(`함께 쓰는 화면 ${Date.now()}`)
  const a = await person(browser, 'ba1')
  const b = await person(browser, 'ba2')

  // b's document socket passes through here, so the test can cut it and refuse new ones while b is "offline".
  let down = false
  const sockets: WebSocketRoute[] = []
  await b.routeWebSocket(/\/ws\/doc\/\d+$/, (ws) => {
    if (down) return void ws.close({ code: 4000, reason: 'offline' })
    ws.connectToServer()
    sockets.push(ws)
  })

  await openDocument(a, id)
  await openDocument(b, id)
  await body(a).click()
  await a.keyboard.type('Overview')
  await a.keyboard.press('Enter')
  await a.keyboard.type('Rules')
  await textOf(b, 1).toBe('Rules')

  // at the same moment: ba1 at the end of the first paragraph, ba2 at the end of the second
  await endOf(a, 0)
  await endOf(b, 1)
  await Promise.all([a.keyboard.type(' typed by ba1', { delay: 25 }), b.keyboard.type(' typed by ba2', { delay: 25 })])
  for (const p of [a, b]) {
    await textOf(p, 0).toBe('Overview typed by ba1')
    await textOf(p, 1).toBe('Rules typed by ba2')
  }
  await expect(b.locator('.collaboration-carets__label', { hasText: '김민준' })).toBeVisible()
  await expect(a.locator('.collaboration-carets__label', { hasText: '이서연' })).toBeVisible()
  await expect(b.getByLabel('함께 보는 사람')).toContainText('김민준')
  await a.screenshot({ path: test.info().outputPath('coedit-carets-ba1-1440.png') })
  await b.screenshot({ path: test.info().outputPath('coedit-carets-ba2-1440.png') })

  // ba2 loses the connection and keeps typing; ba1 types too; when ba2 is back both hold both
  down = true
  await b.context().setOffline(true)
  for (const ws of sockets.splice(0)) await ws.close({ code: 4000, reason: 'offline' })
  await expect(b.locator('.docstatus')).toHaveText('연결 끊김. 고친 내용은 다시 연결되면 보냅니다.')
  await endOf(b, 1)
  await b.keyboard.type(' while offline')
  await endOf(a, 0)
  await a.keyboard.type(' meanwhile')
  await textOf(b, 1).toBe('Rules typed by ba2 while offline')
  await textOf(a, 1).toBe('Rules typed by ba2')
  down = false
  await b.context().setOffline(false)
  await expect(b.locator('.docstatus')).toHaveText('다시 연결됨', { timeout: 15_000 })
  for (const p of [a, b]) {
    await textOf(p, 0).toBe('Overview typed by ba1 meanwhile')
    await textOf(p, 1).toBe('Rules typed by ba2 while offline')
  }

  // a reload shows all of it, from the server
  await a.reload()
  await a.getByRole('tab', { name: '문서' }).click()
  await textOf(a, 0).toBe('Overview typed by ba1 meanwhile')
  await textOf(a, 1).toBe('Rules typed by ba2 while offline')

  // a word typed just now is found by the search, under 문서, and opens the item on its 문서 tab
  const word = `zq${Date.now()}`
  await expect(a.locator('.docstatus')).toHaveText('저장됨')
  await endOf(a, 1)
  await a.keyboard.type(` ${word}`)
  const typed = Date.now()
  await expect.poll(async () => ((await ba1.get(`/api/projects/${projectId}/documents/search?q=${word}`)) as unknown[]).length,
    { timeout: 15_000 }).toBe(1)
  const found = Date.now() - typed
  expect(found).toBeLessThan(10_000)
  test.info().annotations.push({ type: 'search', description: `found ${found} ms after typing` })
  await b.goto('/')
  const box = b.getByRole('combobox', { name: '검색' })
  await b.keyboard.press('ControlOrMeta+k')
  await expect(box).toBeFocused()
  await box.fill(word)
  const results = b.getByRole('listbox', { name: '검색 결과' })
  await expect(results.getByRole('presentation')).toHaveText(['문서'])
  const hit = results.getByRole('option', { name: new RegExp(code) })
  await expect(hit).toContainText(word)
  await hit.click()
  await expect(b).toHaveURL(new RegExp(`/items/${id}$`))
  await expect(b.getByRole('tab', { name: '문서' })).toHaveAttribute('aria-selected', 'true')
  await textOf(b, 1).toContain(word)

  await a.context().close()
  await b.context().close()
})

test('a viewer reads the document but cannot change it', async ({ browser }) => {
  const { id } = await screen(`읽기만 하는 화면 ${Date.now()}`)
  const a = await person(browser, 'ba1')
  await openDocument(a, id)
  await body(a).click()
  await a.keyboard.type('Read me')
  const v = await person(browser, 'viewer1')
  await v.goto(`/items/${id}`)
  await v.getByRole('tab', { name: '문서' }).click()
  await expect(v.locator('.docstatus')).toHaveText('읽기 전용')
  await textOf(v, 0).toBe('Read me')
  await expect(body(v)).toHaveAttribute('contenteditable', 'false')
  await expect(v.getByRole('toolbar', { name: '서식' })).toHaveCount(0)
  await a.context().close()
  await v.context().close()
})
