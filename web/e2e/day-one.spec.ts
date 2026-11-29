import { expect, test, type Browser, type Page } from '@playwright/test'
import { apiAs, loginAs, type ApiClient } from './support'

/**
 * Day one, batch 1 of phase 5 (W2a): what a 현업 writes stays, and a BA's word reaches them. A 현업 edits a body in the
 * detail, closes the tab, opens the item again and reads the edit; a BA comments without @ and the 현업's bell shows
 * it. In a 업무 of its own. With SHOTS_DIR set, each screen is kept there at 1440 px.
 */
test.describe.configure({ mode: 'serial' })
test.use({ viewport: { width: 1440, height: 900 } })

const t = Date.now()
let admin: ApiClient
let ba1: ApiClient
let biz1: ApiClient
let dev1: ApiClient
let projectId: number
let bizId: number
const before = new Map<number, number[]>()

const shot = (page: Page, name: string) =>
  page.screenshot({ path: process.env.SHOTS_DIR ? `${process.env.SHOTS_DIR}/${name}.png` : test.info().outputPath(`${name}.png`) })

test.beforeAll(async () => {
  admin = await apiAs('admin')
  ba1 = await apiAs('ba1')
  biz1 = await apiAs('biz1')
  dev1 = await apiAs('dev1')
  projectId = ((await ba1.get('/api/projects')) as { id: number }[])[0].id
  bizId = ((await admin.post(`/api/admin/projects/${projectId}/biz`, { code: `W${t}`, name: `첫날 ${t}` })) as { id: number }).id
  const byUser = (await admin.get(`/api/admin/projects/${projectId}/user-biz`)) as Record<string, number[]>
  for (const api of [ba1, biz1, dev1]) {
    const id = ((await api.get('/api/auth/me')) as { id: number }).id
    before.set(id, byUser[String(id)] ?? [])
    await admin.put(`/api/admin/users/${id}/biz`, { bizIds: [...before.get(id)!, bizId] })
  }
})

test.afterAll(async () => {
  for (const [id, bizIds] of before) await admin.put(`/api/admin/users/${id}/biz`, { bizIds })
})

async function signedIn(browser: Browser, login: string): Promise<Page> {
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage()
  await loginAs(page, login)
  return page
}

async function made(api: ApiClient, type: string, values: Record<string, unknown>): Promise<number> {
  const r = (await api.post(`/api/projects/${projectId}/batch`, { creates: [{ type, values: { biz: bizId, ...values } }] })) as {
    createdIds: number[]; rejected: unknown[]
  }
  expect(r.rejected).toEqual([])
  return r.createdIds[0]
}

async function requirement(name: string): Promise<number> {
  const r = (await biz1.post(`/api/projects/${projectId}/batch`, {
    creates: [{ type: 'BIZ_REQ', values: { biz: bizId, name, 'fields.content': `${name}의 첫 내용` } }],
  })) as { createdIds: number[]; rejected: unknown[] }
  expect(r.rejected).toEqual([])
  return r.createdIds[0]
}

test('a 현업 edits the body in the detail, closes the tab, opens the item again and reads the edit', async ({ browser }) => {
  const id = await requirement(`본문 ${t}`)
  const page = await signedIn(browser, 'biz1')
  await page.goto(`/items/${id}`)
  const form = page.getByRole('form', { name: '정보' })
  const body = form.getByRole('textbox', { name: /내용/ })
  await expect(body).toContainText(`본문 ${t}의 첫 내용`)
  await body.click()
  await page.keyboard.press('ControlOrMeta+End')
  await page.keyboard.type(` 월말 정산도 넣어 주세요 ${t}`)
  const field = form.locator('.ifield').filter({ has: page.getByRole('textbox', { name: /내용/ }) })
  await expect(field.getByRole('status')).toHaveText('저장됨')
  await shot(page, 'after-f01-info-saved')
  const context = page.context()
  await page.close()

  const again = await context.newPage()
  await again.goto(`/items/${id}`)
  await expect(again.getByRole('form', { name: '정보' }).getByRole('textbox', { name: /내용/ })).toContainText(`월말 정산도 넣어 주세요 ${t}`)
  await context.close()
})

test("a BA comments without @ and the 현업's bell shows it; the note opens the thread", async ({ browser }) => {
  const id = await requirement(`질문 ${t}`)
  await biz1.post(`/api/projects/${projectId}/notifications/read-all`)
  const b = await signedIn(browser, 'biz1')
  await b.goto('/')
  const bell = b.locator('.bell').getByRole('button', { name: /^알림/ })
  await expect(bell).toHaveAccessibleName('알림')

  const a = await signedIn(browser, 'ba1')
  await a.goto(`/items/${id}?tab=comments`)
  await a.getByRole('button', { name: '댓글 쓰기' }).click()
  const box = a.getByRole('textbox', { name: '새 댓글' })
  await box.fill(`정산 기준일이 언제인가요 ${t}`)
  await shot(a, 'after-f02-ba-comment')
  await a.getByRole('button', { name: '등록' }).click()
  await expect(a.getByText(`정산 기준일이 언제인가요 ${t}`).first()).toBeVisible()

  await expect(bell).toHaveAccessibleName('알림 1건 읽지 않음')
  await bell.click()
  const panel = b.getByRole('dialog', { name: '알림' })
  const note = panel.getByRole('listitem').first()
  await expect(note).toContainText('님이 댓글을 달았습니다')
  await expect(note).toContainText(`질문 ${t}`)
  await shot(b, 'after-f02-bell')
  await note.getByRole('button').click()
  await expect(b).toHaveURL(new RegExp(`/items/${id}\\?tab=comments`))
  await expect(b.getByText(`정산 기준일이 언제인가요 ${t}`).first()).toBeVisible()

  await b.goto('/')
  await expect(b.getByRole('region', { name: '답할 댓글' })).toContainText(`정산 기준일이 언제인가요 ${t}`)
  await shot(b, 'after-f02-home-to-answer')
  await a.context().close()
  await b.context().close()
})

/** A 현업 요구사항 of biz1 with no 요구 내용, first in the list. */
async function topRequirement(name: string): Promise<number> {
  const r = (await biz1.post(`/api/projects/${projectId}/batch`, { creates: [{ type: 'BIZ_REQ', values: { biz: bizId, name } }] })) as {
    createdIds: number[]; rejected: unknown[]
  }
  expect(r.rejected).toEqual([])
  await biz1.post(`/api/projects/${projectId}/batch`, { moves: [{ itemId: r.createdIds[0], afterId: null }] })
  return r.createdIds[0]
}

async function gridCell(page: Page, name: string, label: string) {
  await page.goto('/lists/BIZ_REQ')
  await expect(page.locator('section.listpage[data-live="true"]')).toBeVisible()
  const row = await page.getByRole('gridcell', { name, exact: true }).getAttribute('data-r')
  // The grid draws the columns in view: with two 현행 시스템 (another spec's) the link columns are past the right edge.
  await page.getByRole('grid', { name: '현업 요구사항' }).evaluate((g) => g.scrollTo({ left: g.scrollWidth }))
  const col = await page.getByRole('columnheader', { name: label, exact: true }).getAttribute('data-col')
  return page.locator(`[role=gridcell][data-r="${row}"][data-col="${col}"]`)
}

test('the first keys typed on a 요구 내용 cell are its text', async ({ browser }) => {
  const name = `첫 글자 ${t}`
  await topRequirement(name)
  const b = await signedIn(browser, 'biz1')
  await (await gridCell(b, name, '요구 내용')).click()
  // typed before the body's editor has loaded: on a cold page the editor is made twice, and the second one is shown
  await b.keyboard.type('월말')
  const dialog = b.getByRole('dialog', { name: '요구 내용' })
  // the keys land in the editor; the box that held them while it loaded ("요구 내용 여는 중") is gone or empty
  await expect(dialog.getByRole('textbox', { name: '요구 내용', exact: true })).toHaveText('월말')
  await shot(b, 'after-f03-rich-cell-typed')
  await b.context().close()
})

test('a paste of an unknown code onto a link column changes nothing and says why, and a BA field reads as text to a 현업', async ({ browser }) => {
  const name = `연결 붙여넣기 ${t}`
  await topRequirement(name)
  const b = await signedIn(browser, 'biz1')
  await (await gridCell(b, name, 'BA 요구사항')).click()
  await b.getByRole('textbox', { name: '셀 입력' }).evaluate((el) => {
    const data = new DataTransfer()
    data.setData('text/plain', 'REQ-B-99999')
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  })
  await expect(b.getByText('1칸 중 1칸은 넣지 않았습니다. REQ-B-99999는 이 프로젝트에 없습니다.')).toBeVisible()
  await shot(b, 'after-f04-paste-link')

  const ba = await made(ba1, 'BA_REQ', { name: `BA 칸 ${t}`, 'fields.content': 'BA가 쓴 내용' })
  await b.goto(`/items/${ba}`)
  await expect(b.getByRole('form', { name: '정보' })).toBeVisible()
  await shot(b, 'after-f04-info-read-only')
  await b.context().close()
})

// ---- batch 2, on the screens each finding changed

test('the 영향확인 chip leads to what changed, on its 변경 이력; the developer starts from 명세', async ({ browser }) => {
  const table = await made(ba1, 'TABLE', { code: `TW${t}`, name: `첫날 테이블 ${t}`, origin: 'NEW' })
  const program = await made(ba1, 'PROGRAM', { code: `PW${t}`, name: `첫날 프로그램 ${t}`, owner: 'dev1' })
  await ba1.post('/api/links', { type: 'USES', fromId: program, toId: table, attrs: { crud: 'R' } })
  const r = (await ba1.post(`/api/projects/${projectId}/batch`, { edits: [{ itemId: table, field: 'name', value: `첫날 테이블 ${t} 바뀜` }] })) as {
    rejected: unknown[]
  }
  expect(r.rejected).toEqual([])

  const d = await signedIn(browser, 'dev1')
  await d.goto(`/items/${program}`)
  const why = d.getByRole('group', { name: '영향확인 필요' })
  await expect(why.getByRole('link', { name: `TW${t}` })).toBeVisible()
  await shot(d, 'after-f10-impact-chip')
  await why.getByRole('link', { name: `TW${t}` }).click()
  await expect(d).toHaveURL(new RegExp(`/items/${table}\\?tab=history$`))
  await expect(d.getByRole('tab', { name: /이력/ })).toHaveAttribute('aria-selected', 'true')
  await shot(d, 'after-f10-cause-history')

  await d.goto('/')
  const mine = d.getByRole('region', { name: '내 담당 항목' })
  await expect(mine.getByRole('link', { name: new RegExp(`PW${t}`) })).toHaveAttribute('href', `/items/${program}/spec`)
  await shot(d, 'after-f23-dev-home')
  await d.context().close()
})

test('ERD에서 보기 opens the table on the 물리 ERD, and 코드로 찾기 finds a box by its code', async ({ browser }) => {
  const table = await made(ba1, 'TABLE', { code: `TE${t}`, name: `ERD 테이블 ${t}` })
  await made(ba1, 'TABLE', { code: `TF${t}`, name: `ERD 다른 테이블 ${t}` })
  const b = await signedIn(browser, 'ba1')
  await b.goto(`/items/${table}`)
  await shot(b, 'after-f12-detail-erd-link')
  await b.getByRole('link', { name: 'ERD에서 보기' }).click()
  await expect(b).toHaveURL(new RegExp(`/erd/physical\\?focus=${table}$`))
  await expect(b.locator('.react-flow__node.selected')).toContainText(`TE${t}`)
  await expect(b.locator('.react-flow__node').filter({ hasText: `TF${t}` })).toBeVisible()
  const find = b.getByRole('searchbox', { name: '코드로 찾기' })
  await find.fill(`tf${t}`)
  await find.press('Enter')
  await expect(b.locator('.react-flow__node.selected')).toContainText(`TF${t}`)
  await find.fill('없는코드')
  await find.press('Enter')
  await expect(b.getByText('테이블에 없는 코드입니다: 없는코드')).toBeVisible()
  await shot(b, 'after-f12-erd-find')
  await b.context().close()
})

test('the top search puts 요구사항 first even when IO 항목 share the words, and says its shortcut', async ({ browser }) => {
  const words = `정산 내역 ${t}`
  await requirement(`${words} 조회`)
  const screen = await made(ba1, 'SCREEN', { code: `SW${t}`, name: `${words} 화면` })
  const r = (await ba1.post(`/api/projects/${projectId}/batch`, {
    creates: Array.from({ length: 25 }, (_, k) => ({ type: 'SCREEN_IO', parentId: screen, values: { code: `IO${k}`, name: `${words} 항목 ${k}` } })),
  })) as { rejected: unknown[] }
  expect(r.rejected).toEqual([])
  const b = await signedIn(browser, 'biz1')
  await b.goto('/')
  const box = b.getByRole('combobox', { name: '검색' })
  await expect(box).toHaveAttribute('placeholder', /^검색 (⌘K|Ctrl\+K)/)
  await box.fill(words)
  const list = b.getByRole('listbox', { name: '검색 결과' })
  await expect(list.getByRole('option', { name: new RegExp(`${words} 조회`) })).toBeVisible()
  await expect(list.locator('.shead').first()).toHaveText('현업 요구사항')
  await shot(b, 'after-f13-search')
  await b.context().close()
})

test('요구사항 쓰기 takes a file in 첨부 before the first save, and a 현업 removes only their own links', async ({ browser }) => {
  const b = await signedIn(browser, 'biz1')
  await b.goto('/write')
  await b.getByLabel(/^요구사항 이름/).fill(`첨부 ${t}`)
  const files = b.getByRole('region', { name: '첨부' })
  await files.getByLabel('파일 선택', { exact: true }).setInputFiles({ name: `정산표 ${t}.xlsx`, mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: Buffer.from('PK\u0003\u0004 정산표') })
  await expect(files.getByText(`정산표 ${t}.xlsx`)).toBeVisible()
  await expect(b).toHaveURL(/\/write\/\d+$/)
  await shot(b, 'after-f09-write-attached')

  const req = Number(new URL(b.url()).pathname.split('/').pop())
  const ba = await made(ba1, 'BA_REQ', { name: `연결 ${t}`, 'fields.content': '연결 내용' })
  await ba1.post('/api/links', { type: 'REFINES', fromId: req, toId: ba })
  await b.goto(`/items/${req}`)
  await b.getByRole('tab', { name: /^연결/ }).click()
  const edit = b.getByRole('region', { name: '연결 편집' })
  await expect(edit.getByRole('list', { name: '이 항목의 연결' })).toContainText(`연결 ${t}`)
  await expect(edit.getByRole('button', { name: /연결 삭제/ })).toHaveCount(0)
  await shot(b, 'after-f07-links-not-mine')
  await b.context().close()
})

test('the comment box shows the name picked after @, the writers of the item first', async ({ browser }) => {
  const id = await requirement(`부르기 ${t}`)
  const a = await signedIn(browser, 'ba1')
  await a.goto(`/items/${id}?tab=comments`)
  await a.getByRole('button', { name: '댓글 쓰기' }).click()
  const box = a.getByRole('textbox', { name: '새 댓글' })
  // "b" is in ba1, ba2 and biz1: by name 김민준 would come first; the requirement's writer, 최현업, does.
  await box.pressSequentially('확인 부탁드립니다 @b')
  const pick = a.getByRole('listbox', { name: '사용자 선택' })
  await expect(pick.getByRole('option').first()).toContainText('최현업')
  await expect(pick.getByRole('option').nth(1)).toContainText('김민준')
  await shot(a, 'after-f05-mention-ranked')
  await a.keyboard.press('Enter')
  await expect(box).toHaveValue(/@최현업 $/)
  await shot(a, 'after-f05-mention-shown')
  await a.context().close()
})

test('the 주간 보고 says how many 확인요청 wait beside the oldest it shows', async ({ browser }) => {
  const asked = await requirement(`확인 ${t}`)
  const r = (await ba1.post(`/api/projects/${projectId}/batch`, {
    creates: Array.from({ length: 11 }, (_, k) => ({
      type: 'BA_REQ', values: { biz: bizId, name: `확인해 주세요 ${t} ${k}`, 'fields.content': '정산 기준을 이렇게 정리했습니다' },
    })),
  })) as { createdIds: number[]; rejected: unknown[] }
  expect(r.rejected).toEqual([])
  for (const id of r.createdIds) {
    await ba1.post('/api/links', { type: 'REFINES', fromId: asked, toId: id })
    await ba1.post(`/api/items/${id}/flow`, { action: 'REQUEST_CONFIRM', seenStatus: null })
  }
  const b = await signedIn(browser, 'ba1')
  await b.goto('/status/weekly')
  const head = b.getByRole('heading', { name: '확인요청 대기' })
  const says = head.locator('xpath=following-sibling::p[1]')
  await expect(says).toContainText(/\d+건 중 오래된 10건입니다\. 엑셀 내보내기에는 모두 담깁니다\./)
  await expect(says.getByRole('link', { name: '모두 보기' })).toHaveAttribute('href', /\/lists\/BA_REQ\?status=/)
  await head.scrollIntoViewIfNeeded()
  await shot(b, 'after-f08-weekly')
  await b.context().close()
})
