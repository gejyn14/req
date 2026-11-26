import { expect, test, type Browser, type Page } from '@playwright/test'
import { apiAs, loginAs, type ApiClient } from './support'

test.describe.configure({ mode: 'serial' })

let ba1: ApiClient
let admin: ApiClient
let dev1: ApiClient
let projectId: number
let mgId: number
let ba2Id: number
let ba2Biz: number[]
const t = Date.now()

// ba2 works in 회계 (AC); here ba2 adds an IO 항목 to a 화면 of 증거금 (MG), so ba2 gets MG too while this file runs.
test.beforeAll(async () => {
  ba1 = await apiAs('ba1')
  admin = await apiAs('admin')
  dev1 = await apiAs('dev1')
  projectId = ((await ba1.get('/api/projects')) as { id: number }[])[0].id
  mgId = ((await ba1.get(`/api/projects/${projectId}/biz`)) as { id: number; code: string }[]).find((b) => b.code === 'MG')!.id
  ba2Id = ((await (await apiAs('ba2')).get('/api/auth/me')) as { id: number }).id
  ba2Biz = ((await admin.get(`/api/admin/projects/${projectId}/user-biz`)) as Record<string, number[]>)[String(ba2Id)] ?? []
  await admin.put(`/api/admin/users/${ba2Id}/biz`, { bizIds: [...new Set([...ba2Biz, mgId])] })
})

test.afterAll(async () => {
  await admin.put(`/api/admin/users/${ba2Id}/biz`, { bizIds: ba2Biz })
})

async function create(type: string, values: Record<string, unknown>, parentId?: number): Promise<{ id: number; code: string }> {
  const r = (await ba1.post(`/api/projects/${projectId}/batch`, { creates: [{ type, parentId, values }] })) as {
    createdIds: number[]; rejected: unknown[]
  }
  expect(r.rejected).toEqual([])
  const id = r.createdIds[0]
  return { id, code: ((await ba1.get(`/api/items/${id}`)) as { code: string }).code }
}

async function person(browser: Browser, login: string): Promise<Page> {
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage()
  await loginAs(page, login)
  return page
}

/** A drawn stand-in for a screen capture: a title bar, two inputs with their labels, and a button. */
async function capture(page: Page): Promise<Buffer> {
  const b64 = await page.evaluate(() => {
    const c = document.createElement('canvas')
    c.width = 480
    c.height = 200
    const g = c.getContext('2d')!
    g.fillStyle = '#f4f6f8'
    g.fillRect(0, 0, 480, 200)
    g.fillStyle = '#1d5c8a'
    g.fillRect(0, 0, 480, 36)
    g.fillStyle = '#ffffff'
    g.font = '16px sans-serif'
    g.fillText('주문 등록', 14, 24)
    g.fillStyle = '#333333'
    g.font = '13px sans-serif'
    g.fillText('주문번호', 20, 76)
    g.fillText('주문일자', 20, 116)
    g.strokeStyle = '#8a94a6'
    g.strokeRect(96, 60, 220, 24)
    g.strokeRect(96, 100, 220, 24)
    g.fillStyle = '#1d5c8a'
    g.fillRect(364, 152, 96, 30)
    g.fillStyle = '#ffffff'
    g.fillText('저장', 398, 172)
    return c.toDataURL('image/png').split(',')[1]
  })
  return Buffer.from(b64, 'base64')
}

const bell = (page: Page) => page.locator('.bell').getByRole('button', { name: /^알림/ })
const detail = (page: Page) => page.getByRole('region', { name: '항목 상세' })

test('ba1 writes a 화면설계서 with a capture and the live IO view; ba2 adds an IO 항목 in the list and it shows at once; @dev1 reaches dev1', async ({ browser }, info) => {
  const screen = await create('SCREEN', { name: `주문 등록 화면 ${t}`, biz: mgId })
  await create('SCREEN_IO', { code: 'ORD_NO', name: '주문번호', 'fields.io': '출력', 'fields.data_type': 'CHAR(12)' }, screen.id)
  await create('SCREEN_IO', { code: 'ORD_DT', name: '주문일자', 'fields.io': '입력', 'fields.data_type': 'DATE' }, screen.id)
  const req = await create('BA_REQ', { name: `주문 등록 요구 ${t}`, biz: mgId })
  await dev1.post(`/api/projects/${projectId}/notifications/read-all`)

  const a = await person(browser, 'ba1')
  await a.goto(`/items/${screen.id}`)
  await a.getByRole('tab', { name: '문서' }).click()
  await expect(a.locator('.docstatus')).toHaveText('저장됨')
  const body = a.getByRole('textbox', { name: '문서' })
  await body.click()
  await a.getByRole('button', { name: '제목 2' }).click()
  await a.keyboard.type('주문 등록')
  await a.keyboard.press('Enter')
  await a.keyboard.type('고객이 주문을 등록합니다. 저장하면 주문번호를 받습니다.')
  await a.keyboard.press('Enter')
  await a.locator('.rttools input[type=file]').setInputFiles({ name: '주문등록.png', mimeType: 'image/png', buffer: await capture(a) })
  await expect(body.locator('img')).toBeVisible()

  // the IO view: the 화면's IO 항목 with the list's columns, read-only, drawn from the live list
  await a.getByRole('button', { name: 'IO 항목 넣기' }).click()
  const io = body.getByRole('table', { name: '화면 IO 항목' })
  await expect(io.getByRole('row')).toHaveCount(3)
  expect((await io.getByRole('columnheader').allTextContents()).slice(0, 5)).toEqual(['항목ID', '항목명', '구분', '입출력', '데이터 타입'])
  await expect(io).toContainText('ORD_NO주문번호현행출력CHAR(12)')
  await expect(io).toContainText('ORD_DT주문일자현행입력DATE')

  // # an item and @ a person, as in every body
  await body.locator('p', { hasText: '고객이' }).click()
  await a.keyboard.press('End')
  await a.keyboard.type(` 근거 #${req.code}`)
  const items = a.getByRole('listbox', { name: '항목 선택' })
  await expect(items.getByRole('option').first()).toContainText(req.code)
  await a.keyboard.press('Enter')
  await expect(items).toHaveCount(0)
  await a.keyboard.type(' 확인 @박개')
  const people = a.getByRole('listbox', { name: '사용자 선택' })
  await expect(people.getByRole('option').first()).toContainText('박개발')
  await a.keyboard.press('Enter')
  await expect(body.getByText('@박개발')).toBeVisible()

  // ba2 opens the list the view links to (just this 화면's rows) and adds one: ba1's view shows it without a reload
  const href = await body.getByRole('link', { name: '목록에서 보기' }).getAttribute('href')
  expect(href).toBe(`/lists/SCREEN_IO?biz=${mgId}&parent=${screen.id}`)
  const b = await person(browser, 'ba2')
  await b.goto(href!)
  const grid = b.getByRole('grid', { name: '화면 IO 항목' })
  await expect(grid).toBeVisible()
  await expect(b.getByRole('button', { name: `상위 항목 ${screen.code} 조건 지우기` })).toBeVisible()
  await expect(grid.getByText('ORD_NO', { exact: true })).toBeVisible()
  await expect(grid.getByText('ORD_DT', { exact: true })).toBeVisible()
  await b.getByRole('button', { name: '행 추가' }).click()
  await b.keyboard.type('ORD_QTY')
  await b.keyboard.press('Tab')
  await b.keyboard.type('주문수량')
  await b.keyboard.press('Enter')
  await expect(io.getByRole('row')).toHaveCount(4)
  await expect(io).toContainText('ORD_QTY주문수량')
  const rows = (await ba1.get(`/api/projects/${projectId}/items?type=SCREEN_IO&parent=${screen.id}`)) as { items: { code: string }[] }
  expect(rows.items.map((r) => r.code).sort()).toEqual(['ORD_DT', 'ORD_NO', 'ORD_QTY'])
  await b.context().close()

  await body.locator('p', { hasText: '고객이' }).click() // the caret leaves the IO view, so the capture shows it plain
  await expect(body.locator('img')).toBeVisible() // the view went after the capture, not in its place
  expect(await body.locator('img').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(480)
  await a.screenshot({ path: info.outputPath('screen-design-1440.png') })

  // the readable copy names dev1: dev1's bell says so, and the note opens the document
  const d = await person(browser, 'dev1')
  await expect(bell(d)).toHaveAccessibleName('알림 1건 읽지 않음', { timeout: 20_000 })
  await bell(d).click()
  const note = d.getByRole('dialog', { name: '알림' }).getByRole('listitem').first()
  await expect(note).toContainText('김민준님이 문서에서 언급했습니다')
  await expect(note).toContainText(`주문 등록 화면 ${t}`)
  await note.getByRole('button').click()
  await expect(d).toHaveURL(new RegExp(`/items/${screen.id}\\?tab=document$`))
  await expect(d.getByRole('tab', { name: '문서' })).toHaveAttribute('aria-selected', 'true')
  await expect(d.getByRole('textbox', { name: '문서' }).getByText('@박개발')).toBeVisible()
  await expect(d.getByRole('table', { name: '화면 IO 항목' }).getByRole('row')).toHaveCount(4)

  // 개발 명세 prints the document with the IO view as a table of the rows as the page read them
  await d.goto(`/items/${screen.id}/spec`)
  const printed = d.getByRole('textbox', { name: '문서' }).getByRole('table', { name: `${screen.code} 화면 IO 항목` })
  await expect(printed.getByRole('row')).toHaveCount(4)
  await expect(printed).toContainText('ORD_QTY주문수량')
  await d.screenshot({ path: info.outputPath('screen-design-spec-1440.png') })

  // the item it names shows the 화면's document among where it is mentioned
  await d.goto(`/items/${req.id}`)
  await detail(d).getByRole('tab', { name: '연결' }).click()
  const by = detail(d).getByRole('list', { name: '언급된 곳' }).getByRole('listitem')
  await expect(by).toHaveCount(1)
  await expect(by).toContainText(screen.code)
  await expect(by).toContainText('문서')
  await d.context().close()
  await a.context().close()
})
