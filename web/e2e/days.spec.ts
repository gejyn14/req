import { expect, test, type Browser, type Page } from '@playwright/test'
import { apiAs, BASE_URL, loginAs, type ApiClient } from './support'

/**
 * A 현업's day and a BA's day after phase 5 batch 3 (W2c), each walked in the browser in a 업무 of its own. With
 * SHOTS_DIR set, each screen is kept there at 1440 px.
 */
test.describe.configure({ mode: 'serial' })
test.use({ viewport: { width: 1440, height: 900 } })

const t = Date.now()
let admin: ApiClient
let ba1: ApiClient
let biz1: ApiClient
let projectId: number
let bizId: number
const before = new Map<number, number[]>()

const shot = (page: Page, name: string) =>
  page.screenshot({ path: process.env.SHOTS_DIR ? `${process.env.SHOTS_DIR}/${name}.png` : test.info().outputPath(`${name}.png`) })

const idOf = async (api: ApiClient) => ((await api.get('/api/auth/me')) as { id: number }).id

test.beforeAll(async () => {
  admin = await apiAs('admin')
  ba1 = await apiAs('ba1')
  biz1 = await apiAs('biz1')
  projectId = ((await ba1.get('/api/projects')) as { id: number }[])[0].id
  bizId = ((await admin.post(`/api/admin/projects/${projectId}/biz`, { code: `D${t}`, name: `하루 ${t}` })) as { id: number }).id
  const byUser = (await admin.get(`/api/admin/projects/${projectId}/user-biz`)) as Record<string, number[]>
  for (const api of [ba1, biz1]) {
    const id = await idOf(api)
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

const batch = (api: ApiClient, b: unknown) =>
  api.post(`/api/projects/${projectId}/batch`, b) as Promise<{ createdIds: number[]; rejected: unknown[] }>

/** Puts a 40×30 PNG on the clipboard, as a screenshot tool does. */
async function screenshotOnClipboard(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const canvas = document.createElement('canvas')
    canvas.width = 40
    canvas.height = 30
    const g = canvas.getContext('2d')!
    g.fillStyle = '#1d5c8a'
    g.fillRect(0, 0, 40, 30)
    const blob = await new Promise<Blob>((resolve) => canvas.toBlob((b) => resolve(b!), 'image/png'))
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
  })
}

interface Node {
  type: string
  text?: string
  content?: Node[]
}

test('현업 day: first login, a screenshot then more text, leave and come back, a 확인요청 answered beside the original, then taken back', async ({ browser }) => {
  // first login: an account made for the team, its 업무 given, the password changed
  const login = `day${t}`
  const made = (await admin.post('/api/admin/users', { login, displayName: `하루현업`, department: '정산팀', role: 'BUSINESS' })) as {
    id: number; tempPassword: string
  }
  await admin.put(`/api/admin/users/${made.id}/biz`, { bizIds: [bizId] })
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE_URL })
  const page = await context.newPage()
  await page.goto('/')
  await page.getByLabel('아이디', { exact: true }).fill(login)
  await page.getByLabel('비밀번호').fill(made.tempPassword)
  await page.getByRole('button', { name: '로그인' }).click()
  await expect(page).toHaveURL(/\/password$/)
  await page.getByLabel('현재 비밀번호').fill(made.tempPassword)
  await page.getByLabel('새 비밀번호', { exact: true }).fill('Chang3d!Pass99')
  await page.getByLabel('새 비밀번호 확인').fill('Chang3d!Pass99')
  await page.getByRole('button', { name: '변경' }).click()
  await expect(page).toHaveURL(/\/$/)
  await shot(page, 'w2c-day-01-first-home')

  // write: the 업무 is the person's own, a screenshot, then the text that explains it, below it
  const main = page.getByRole('main')
  await main.getByRole('link', { name: '요구사항 쓰기' }).click()
  await expect(page).toHaveURL(/\/write$/)
  const name = `정산 마감 알림 ${t}`
  await main.getByLabel(/^요구사항 이름/).fill(name)
  await expect(main.getByLabel(/^업무/)).toHaveValue(String(bizId))
  const body = main.getByRole('textbox', { name: '요구 내용' })
  await body.click()
  await page.keyboard.type('마감 화면에서 이렇게 보입니다.')
  await page.keyboard.press('Enter')
  await screenshotOnClipboard(page)
  await page.keyboard.press('ControlOrMeta+v')
  await expect(body.locator('img')).toHaveCount(1)
  await expect(page).toHaveURL(/\/write\/\d+$/)
  const id = Number(new URL(page.url()).pathname.split('/').pop())
  await page.keyboard.type('마감 하루 전에 알려 주세요.')
  await expect(body.locator('img + p')).toHaveText('마감 하루 전에 알려 주세요.')
  await shot(page, 'w2c-day-02-screenshot-then-text')

  // leave for 내 할 일: it is kept, and says where; Back opens it again
  await page.getByRole('navigation').getByRole('link', { name: '내 할 일' }).click()
  await expect(page.getByRole('status').filter({ hasText: '작성중으로 저장했습니다' })).toBeVisible()
  await shot(page, 'w2c-day-03-left')
  await page.goBack()
  await expect(page).toHaveURL(new RegExp(`/write/${id}$`))
  await expect(main.getByRole('textbox', { name: '요구 내용' }).locator('img + p')).toHaveText('마감 하루 전에 알려 주세요.')
  const saved = (await biz1.get(`/api/items/${id}`)) as { fields: { content: { doc: Node } } }
  const blocks = saved.fields.content.doc.content!.map((n) => n.type)
  expect(blocks.indexOf('paragraph', blocks.indexOf('image'))).toBeGreaterThan(blocks.indexOf('image'))
  await main.getByRole('button', { name: '제출', exact: true }).click()
  await expect(main.getByRole('region', { name: '제출 완료' })).toBeVisible()

  // ba1 refines it and asks this 현업 to confirm, with a 한마디
  const ba = (await batch(ba1, { creates: [{ type: 'BA_REQ', values: { biz: bizId, name: `${name} 반영`, 'fields.content': '마감 D-1 09시에 알림' } }] }))
    .createdIds[0]
  await ba1.post('/api/links', { type: 'REFINES', fromId: id, toId: ba })
  await ba1.post(`/api/items/${ba}/flow`, { action: 'REQUEST_CONFIRM', seenStatus: null, text: '알림 시각을 봐 주세요', recipients: [made.id] })

  // the 현업 reads the original beside the BA's, confirms once, and takes it back
  await page.goto(`/items/${ba}`)
  const strip = page.getByRole('region', { name: '진행' })
  await expect(strip.getByLabel('한마디')).toHaveText('알림 시각을 봐 주세요')
  const origin = page.getByRole('region', { name: '원래 현업 요구사항' })
  await expect(origin).toContainText(name)
  await expect(origin.locator('img')).toHaveCount(1)
  await page.locator('.dhead').getByRole('button', { name: '링크 복사' }).click()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(`${BASE_URL}/items/${ba}`)
  await shot(page, 'w2c-day-04-confirm-beside-original')
  await strip.getByRole('button', { name: '확인', exact: true }).click()
  await page.getByRole('dialog', { name: '확인할까요?' }).getByRole('button', { name: '확인', exact: true }).click()
  await expect(strip.getByLabel('상태')).toHaveText('확인완료')
  await strip.getByRole('button', { name: '확인 취소', exact: true }).click()
  await expect(strip.getByLabel('상태')).toHaveText('확인요청')
  await expect(strip.getByRole('button', { name: '확인', exact: true })).toBeEnabled()
  await shot(page, 'w2c-day-05-taken-back')
  await context.close()
})

test('링크 복사 stays in the header of a rejected 현업 요구사항 beside its 반려 사유 in the 진행 줄, and on the thread a mention alert opens', async ({ browser }) => {
  const name = `범위 밖 요청 ${t}`
  const req = (await batch(biz1, { creates: [{ type: 'BIZ_REQ', values: { biz: bizId, name, 'fields.content': '모든 화면을 새로 그려 주세요.' } }] }))
    .createdIds[0]
  await biz1.post(`/api/items/${req}/flow`, { action: 'SUBMIT', seenStatus: null })
  await ba1.post(`/api/items/${req}/flow`, { action: 'REJECT', seenStatus: null, text: '이번 범위 밖입니다' })
  await ba1.post(`/api/items/${req}/comments`, { field: null, body: `@[최현업](user:${await idOf(biz1)}) 다음 차수로 옮깁니다 ${t}\n둘째 줄` })
  await expect.poll(async () => JSON.stringify(await biz1.get(`/api/projects/${projectId}/notifications`))).toContain(`다음 차수로 옮깁니다 ${t}`)

  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE_URL })
  const page = await context.newPage()
  await loginAs(page, 'biz1')
  await page.goto(`/items/${req}`)
  await expect(page.getByRole('group', { name: '진행 줄' })).toContainText('반려했습니다. 사유: 이번 범위 밖입니다')
  await page.locator('.dhead').getByRole('button', { name: '링크 복사' }).click()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(`${BASE_URL}/items/${req}`)
  await shot(page, 'w2c-int-copylink-rejected')

  await page.locator('.bell').getByRole('button', { name: /^알림/ }).click()
  const note = page.getByRole('dialog', { name: '알림' }).getByRole('listitem').filter({ hasText: `다음 차수로 옮깁니다 ${t}` })
  await expect(note).toContainText('김민준님이 언급했습니다')
  await expect(note).not.toContainText('둘째 줄')
  await note.getByRole('button').click()
  await expect(page).toHaveURL(new RegExp(`/items/${req}\\?tab=comments`))
  const thread = page.getByRole('article', { name: /^댓글 스레드/ }).filter({ hasText: `다음 차수로 옮깁니다 ${t}` })
  await thread.getByRole('button', { name: '링크 복사' }).click()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(new RegExp(`/items/${req}\\?tab=comments#`))
  await shot(page, 'w2c-int-copylink-thread')
  await context.close()
})

test('BA day: a BA 요구사항 made from a 현업 요구사항, a 확인요청 with a 한마디, then ⌘↓ and Shift over 200 rows', async ({ browser }) => {
  const name = `월말 정산 보고서 ${t}`
  const req = (await batch(biz1, { creates: [{ type: 'BIZ_REQ', values: { biz: bizId, name, 'fields.content': '월말에 정산 보고서를 받고 싶습니다.' } }] }))
    .createdIds[0]
  await biz1.post(`/api/items/${req}/flow`, { action: 'SUBMIT', seenStatus: null })

  const page = await signedIn(browser, 'ba1')
  await page.goto(`/items/${req}`)
  await page.getByRole('tab', { name: '연결' }).click()
  await page.getByRole('button', { name: 'BA 요구사항 만들기' }).click()
  await expect(page).toHaveURL(/\/items\/\d+/)
  await expect.poll(() => Number(new URL(page.url()).pathname.split('/')[2])).not.toBe(req)
  const ba = Number(new URL(page.url()).pathname.split('/')[2])
  const item = (await ba1.get(`/api/items/${ba}`)) as { type: string; name: string; ownerId: number }
  expect([item.type, item.name, item.ownerId]).toEqual(['BA_REQ', name, await idOf(ba1)])
  await shot(page, 'w2c-day-06-ba-made')

  // made with the name alone: 확인요청 waits for what the BA writes
  await page.goto(`/items/${ba}`)
  const strip = page.getByRole('region', { name: '진행' })
  await expect(strip.getByRole('button', { name: '확인요청', exact: true })).toBeDisabled()
  await page.getByRole('form', { name: '정보' }).getByRole('textbox', { name: '요구사항', exact: true }).click()
  await page.keyboard.type('월말 마감 다음 날 09시에 정산 보고서를 메일로 보낸다.')
  await expect.poll(async () => ((await ba1.get(`/api/items/${ba}`)) as { fields: { content?: { text?: string } } }).fields.content?.text)
    .toContain('월말 마감')
  await expect(strip.getByRole('button', { name: '확인요청', exact: true })).toBeEnabled()
  // a 조회 user is never asked: chosen anyway, the server refuses the request, and the picker never offers one
  const viewer1 = await apiAs('viewer1')
  await expect(ba1.post(`/api/items/${ba}/flow`, { action: 'REQUEST_CONFIRM', seenStatus: '작성중', recipients: [await idOf(viewer1)] }))
    .rejects.toThrow(/-> 400 .*INVALID_RECIPIENT/)
  await strip.getByRole('button', { name: '확인요청', exact: true }).click()
  const ask = page.getByRole('dialog', { name: '확인요청' })
  await expect(ask.getByRole('button', { name: '최현업 빼기' })).toBeVisible()
  const search = ask.getByRole('searchbox', { name: '받는 사람 찾기' })
  const readers = page.waitForResponse((r) => r.url().includes('/api/users?q=viewer1'))
  await search.fill('viewer1')
  expect(await (await readers).json()).toEqual([])
  await expect(ask.getByRole('list', { name: '찾은 사람' })).toBeHidden()
  await search.fill('dev1')
  await expect(ask.getByRole('list', { name: '찾은 사람' }).getByRole('button', { name: /박개발/ })).toBeVisible()
  await search.fill('')
  await ask.getByRole('textbox', { name: /한마디/ }).fill('보고서 열 순서를 봐 주세요')
  await shot(page, 'w2c-day-07-request-dialog')
  await ask.getByRole('button', { name: '확인요청', exact: true }).click()
  await expect(strip.getByLabel('상태')).toHaveText('확인요청')
  await expect(strip.getByLabel('한마디')).toHaveText('보고서 열 순서를 봐 주세요')
  await expect(viewer1.post(`/api/items/${ba}/flow`, { action: 'CONFIRM', seenStatus: '확인요청' })).rejects.toThrow(/-> 409 .*REFUSED/)

  // 200 rows of the 업무: ⌘↓ reaches the last, Shift+⌘↑ selects them all
  const creates = Array.from({ length: 200 }, (_, i) => ({ type: 'SCREEN', values: { biz: bizId, code: `DS${t}${String(i).padStart(3, '0')}`, name: `화면 ${i}` } }))
  expect((await batch(ba1, { creates })).rejected).toEqual([])
  await page.goto(`/lists/SCREEN?biz=${bizId}`)
  await expect(page.locator('section.listpage[data-live="true"]')).toBeVisible()
  const grid = page.getByRole('grid', { name: '화면' })
  await grid.locator('[role=gridcell][data-r="0"][data-col="name"]').click()
  await page.keyboard.press('ControlOrMeta+ArrowDown')
  await expect(grid).toHaveAttribute('data-active', '199:name')
  await page.keyboard.press('ControlOrMeta+Shift+ArrowUp')
  await expect(grid).toHaveAttribute('data-active', '0:name')
  await expect(page.getByRole('status', { name: '선택한 행' })).toHaveText('200행 선택')
  await shot(page, 'w2c-day-08-200-rows')
  await page.context().close()
})
