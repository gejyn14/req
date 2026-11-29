import { expect, test, type Browser, type Locator, type Page } from '@playwright/test'
import { apiAs, loginAs, type ApiClient } from './support'

test.describe.configure({ mode: 'serial' })

let ba1: ApiClient
let biz1: ApiClient
let dev1: ApiClient
let projectId: number
let mgId: number
let biz1Id: number

test.beforeAll(async () => {
  ba1 = await apiAs('ba1')
  biz1 = await apiAs('biz1')
  dev1 = await apiAs('dev1')
  projectId = ((await ba1.get('/api/projects')) as { id: number }[])[0].id
  mgId = ((await ba1.get(`/api/projects/${projectId}/biz`)) as { id: number; code: string }[]).find((b) => b.code === 'MG')!.id
  biz1Id = ((await biz1.get('/api/auth/me')) as { id: number }).id
})

const batch = (api: ApiClient, b: unknown) =>
  api.post(`/api/projects/${projectId}/batch`, b) as Promise<{ createdIds: (number | null)[]; rejected: unknown[] }>

async function create(api: ApiClient, type: string, values: Record<string, unknown>): Promise<number> {
  const content = type.endsWith('_REQ') ? { 'fields.content': `${values.name}의 내용` } : {}
  const r = await batch(api, { creates: [{ type, values: { biz: mgId, ...content, ...values } }] })
  expect(r.rejected).toEqual([])
  return r.createdIds[0]!
}

/** Earlier specs told these users things: read, so each bell starts at 0. */
const readAll = (api: ApiClient) => api.post(`/api/projects/${projectId}/notifications/read-all`)

const mentionBiz1 = (itemId: number, text: string) => ba1.post(`/api/items/${itemId}/comments`, { field: null, body: `@[최현업](user:${biz1Id}) ${text}` })

async function signedIn(browser: Browser, login: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage()
  await loginAs(page, login)
  return page
}

const bell = (page: Page) => page.locator('.bell').getByRole('button', { name: /^알림/ })

async function openBell(page: Page): Promise<Locator> {
  await bell(page).click()
  const panel = page.getByRole('dialog', { name: '알림' })
  await expect(panel).toBeVisible()
  return panel
}

test('ba1 mentions biz1: the badge rises without a reload, the note opens the item on 댓글, and the badge falls', async ({ browser }) => {
  const t = Date.now()
  await readAll(biz1)
  const b = await signedIn(browser, 'biz1')
  await b.goto('/lists/BIZ_REQ')
  await expect(bell(b)).toHaveAccessibleName('알림')

  const itemId = await create(ba1, 'BA_REQ', { name: `언급 ${t}` })
  await mentionBiz1(itemId, `봐 주세요 ${t}`)
  await expect(bell(b)).toHaveAccessibleName('알림 1건 읽지 않음')
  await b.screenshot({ path: test.info().outputPath('bell-badge.png') })

  const panel = await openBell(b)
  const note = panel.getByRole('listitem').first()
  await expect(note).toContainText('김민준님이 언급했습니다')
  await expect(note).toContainText(`언급 ${t}`)
  await b.screenshot({ path: test.info().outputPath('bell-notes.png') })
  await note.getByRole('button').click()
  await expect(b).toHaveURL(new RegExp(`/items/${itemId}\\?tab=comments$`))
  await expect(b.getByRole('tab', { name: /^댓글/ })).toHaveAttribute('aria-selected', 'true')
  await expect(b.getByText(`봐 주세요 ${t}`).first()).toBeVisible()
  await expect(bell(b)).toHaveAccessibleName('알림')
  await b.context().close()
})

test("ba1's 확인요청 waits under biz1's 확인 대기 and opens the requirement", async ({ browser }) => {
  const t = Date.now()
  const bizReq = await create(biz1, 'BIZ_REQ', { name: `현업 ${t}` })
  const baReq = await create(ba1, 'BA_REQ', { name: `확인해 주세요 ${t}` })
  await ba1.post('/api/links', { type: 'REFINES', fromId: bizReq, toId: baReq })
  await ba1.post(`/api/items/${baReq}/flow`, { action: 'REQUEST_CONFIRM', seenStatus: null })

  const b = await signedIn(browser, 'biz1')
  const panel = await openBell(b)
  await panel.getByRole('tab', { name: /^확인 대기/ }).click()
  const row = panel.getByRole('listitem').filter({ hasText: `확인해 주세요 ${t}` })
  await expect(row).toContainText('김민준 요청')
  await b.screenshot({ path: test.info().outputPath('bell-confirm.png') })
  await row.getByRole('button').click()
  await expect(b).toHaveURL(new RegExp(`/items/${baReq}$`))
  await b.context().close()
})

test("a 신규 table's rename waits under dev1's 영향확인 대기, grouped by the table, and the group's 영향확인 완료 clears it", async ({ browser }) => {
  const t = Date.now()
  const code = `TNN${t}`
  const table = await create(ba1, 'TABLE', { code, name: `알림 테이블 ${t}`, origin: 'NEW' })
  await readAll(dev1)
  for (const n of [1, 2]) {
    const program = await create(ba1, 'PROGRAM', { code: `PNN${t}${n}`, name: `알림 프로그램 ${t} ${n}`, owner: 'dev1' })
    await ba1.post('/api/links', { type: 'USES', fromId: program, toId: table, attrs: { crud: 'R' } })
  }
  // the two links are one 연결 note to the 프로그램s' 담당, from the one who linked, written once the bell's lane runs: read it too
  await expect.poll(async () => ((await dev1.get(`/api/projects/${projectId}/notifications`)) as { items: { kind: string; changes: string | null }[] })
    .items.filter((x) => x.kind === 'LINKED' && x.changes === `${code} ← 알림 프로그램 ${t} 1, 알림 프로그램 ${t} 2`).length).toBe(1)
  await readAll(dev1)
  const d = await signedIn(browser, 'dev1')
  await expect(bell(d)).toHaveAccessibleName('알림')

  expect((await batch(ba1, { edits: [{ itemId: table, field: 'name', value: `알림 테이블 ${t} 수정` }] })).rejected).toEqual([])
  await expect(bell(d)).toHaveAccessibleName('알림 1건 읽지 않음')
  const panel = await openBell(d)
  await panel.getByText(`${code}의 이름이 바뀌었습니다. 내 항목 2개를 다시 보세요`).click()
  await expect(panel.getByRole('tab', { name: /^영향확인 대기/ })).toHaveAttribute('aria-selected', 'true')
  const group = panel.getByRole('group', { name: `${code} 변경` })
  await expect(group).toContainText('내 항목 2개')
  await expect(group.getByRole('listitem')).toHaveText([new RegExp(`PNN${t}1`), new RegExp(`PNN${t}2`)])
  await d.screenshot({ path: test.info().outputPath('bell-recheck.png') })
  await group.getByRole('button', { name: '2개 다 봤음 · 영향확인 완료', exact: true }).click()
  await expect(group).toHaveCount(0)
  expect(((await dev1.get(`/api/projects/${projectId}/todo`)) as { recheck: { source: { id: number } }[] }).recheck.map((g) => g.source.id))
    .not.toContain(table)
  await expect(bell(d)).toHaveAccessibleName('알림')
  await d.context().close()
})

test('a 연결 note opens the links it holds, by the item each landed on, each end opening its item', async ({ browser }) => {
  const t = Date.now()
  const code = `TLN${t}`
  const table = await create(ba1, 'TABLE', { code, name: `연결 테이블 ${t}`, origin: 'NEW' })
  const programs = [await create(ba1, 'PROGRAM', { code: `PLN${t}1`, name: `연결 프로그램 1`, owner: 'dev1' }),
    await create(ba1, 'PROGRAM', { code: `PLN${t}2`, name: `연결 프로그램 2`, owner: 'dev1' })]
  await readAll(dev1)
  for (const program of programs) await ba1.post('/api/links', { type: 'USES', fromId: program, toId: table, attrs: { crud: 'R' } })
  await expect.poll(async () => ((await dev1.get(`/api/projects/${projectId}/notifications`)) as { items: { kind: string; read: boolean; changes: string | null }[] })
    .items.some((x) => x.kind === 'LINKED' && !x.read && (x.changes ?? '').includes(`${code} ← 연결 프로그램 1, 연결 프로그램 2`))).toBe(true)

  const d = await signedIn(browser, 'dev1')
  const panel = await openBell(d)
  // other specs leave ba1's 연결 notes for dev1 too: this one holds this test's lines, the links added said as such
  await panel.getByRole('button', { name: new RegExp(`^김민준님이 내 항목 2개를 ${code}에 연결했습니다`) }).click()
  await expect(d).toHaveURL(/\/notes\/\d+$/)
  for (const n of [1, 2]) {
    const group = d.locator('section').filter({ has: d.getByRole('heading', { level: 3, name: `PLN${t}${n} 연결 프로그램 ${n}` }) })
    await expect(group.getByRole('listitem')).toHaveText([`사용 추가: ${code} 연결 테이블 ${t}`])
  }
  await d.screenshot({ path: test.info().outputPath('linked-note.png') })
  await d.getByRole('link', { name: code, exact: true }).first().click()
  await expect(d).toHaveURL(new RegExp(`/items/${table}$`))
  await d.context().close()
})

test('after the browser was offline the count is right again', async ({ browser }) => {
  const t = Date.now()
  await readAll(biz1)
  const b = await signedIn(browser, 'biz1')
  await expect(bell(b)).toHaveAccessibleName('알림')

  await b.context().setOffline(true)
  const itemId = await create(ba1, 'BA_REQ', { name: `오프라인 ${t}` })
  await mentionBiz1(itemId, '하나')
  await mentionBiz1(itemId, '둘')
  await b.context().setOffline(false)
  await expect(bell(b)).toHaveAccessibleName('알림 2건 읽지 않음')
  await b.context().close()
})
