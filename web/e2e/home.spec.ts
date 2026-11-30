import { expect, test, type Browser, type Page } from '@playwright/test'
import { apiAs, loginAs, type ApiClient } from './support'

test.describe.configure({ mode: 'serial' })

let ba1: ApiClient
let biz1: ApiClient
let projectId: number
let mgId: number

test.beforeAll(async () => {
  ba1 = await apiAs('ba1')
  biz1 = await apiAs('biz1')
  projectId = ((await ba1.get('/api/projects')) as { id: number }[])[0].id
  mgId = ((await ba1.get(`/api/projects/${projectId}/biz`)) as { id: number; code: string }[]).find((b) => b.code === 'MG')!.id
})

async function create(api: ApiClient, type: string, values: Record<string, unknown>): Promise<number> {
  const content = type.endsWith('_REQ') ? { 'fields.content': `${values.name}의 내용` } : {}
  const r = (await api.post(`/api/projects/${projectId}/batch`, { creates: [{ type, values: { biz: mgId, ...content, ...values } }] })) as {
    createdIds: number[]
    rejected: unknown[]
  }
  expect(r.rejected).toEqual([])
  return r.createdIds[0]
}

/** Signed in at 1440 px, landing on `/`. */
async function signedIn(browser: Browser, login: string): Promise<Page> {
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage()
  await loginAs(page, login)
  await expect(page).toHaveURL(/\/$/)
  await expect(page.getByRole('heading', { level: 2, name: '내 할 일' })).toBeVisible()
  return page
}

const section = (page: Page, name: string) => page.getByRole('main').getByRole('region', { name, exact: true })

test("biz1 lands on 내 할 일 and finds ba1's 확인요청 under 확인 대기", async ({ browser }) => {
  const t = Date.now()
  const bizReq = await create(biz1, 'BIZ_REQ', { name: `홈 현업 ${t}` })
  const baReq = await create(ba1, 'BA_REQ', { name: `홈 확인해 주세요 ${t}` })
  await ba1.post('/api/links', { type: 'REFINES', fromId: bizReq, toId: baReq })
  await ba1.post(`/api/items/${baReq}/flow`, { action: 'REQUEST_CONFIRM', seenStatus: null })

  const b = await signedIn(browser, 'biz1')
  const confirm = section(b, '확인 대기')
  const row = confirm.getByRole('listitem').filter({ hasText: `홈 확인해 주세요 ${t}` })
  await expect(row).toContainText('김민준 요청')
  // no 영향확인 대기 for a 현업 (F18), not even in the line of empty ones
  expect(await sectionsHold(b, ['확인 대기', '답할 댓글', '반려된 내 요구사항', '내 요구사항 진행', '최근 본 항목'])).not.toContain('영향확인 대기')
  await b.screenshot({ path: test.info().outputPath('home-biz1.png'), fullPage: true })

  await confirm.getByRole('link', { name: '더 보기' }).click()
  await expect(b.getByRole('dialog', { name: '알림' }).getByRole('tab', { name: /^확인 대기/ })).toHaveAttribute('aria-selected', 'true')
  await expect(b).toHaveURL(/\/$/)
  await b.keyboard.press('Escape')
  await row.getByRole('link').click()
  await expect(b).toHaveURL(new RegExp(`/items/${baReq}$`))
  await b.context().close()
})

test('ba1 finds what biz1 submitted under 분석 대기', async ({ browser }) => {
  const t = Date.now()
  const bizReq = await create(biz1, 'BIZ_REQ', { name: `홈 분석해 주세요 ${t}` })
  const a = await signedIn(browser, 'ba1')
  await expect(section(a, '분석 대기').getByRole('listitem').filter({ hasText: `홈 분석해 주세요 ${t}` })).toHaveCount(0)

  await biz1.post(`/api/items/${bizReq}/flow`, { action: 'SUBMIT', seenStatus: null })
  await a.reload()
  const row = section(a, '분석 대기').getByRole('listitem').filter({ hasText: `홈 분석해 주세요 ${t}` })
  await expect(row).toContainText('최현업 제출')
  await a.screenshot({ path: test.info().outputPath('home-ba1.png'), fullPage: true })
  await a.context().close()
})

test("dev1 sees a 신규 table's change under 영향확인 대기 without a reload, and clears it from the home", async ({ browser }) => {
  const t = Date.now()
  const code = `THM${t}`
  const table = await create(ba1, 'TABLE', { code, name: `홈 테이블 ${t}`, origin: 'NEW' })
  for (const n of [1, 2]) {
    const program = await create(ba1, 'PROGRAM', { code: `PHM${t}${n}`, name: `홈 프로그램 ${t} ${n}`, owner: 'dev1' })
    await ba1.post('/api/links', { type: 'USES', fromId: program, toId: table, attrs: { crud: 'R' } })
  }
  const d = await signedIn(browser, 'dev1')
  await expect(section(d, '내 담당 항목').getByRole('listitem').filter({ hasText: `PHM${t}2` })).toContainText('새로 지정')

  const r = (await ba1.post(`/api/projects/${projectId}/batch`, { edits: [{ itemId: table, field: 'name', value: `홈 테이블 ${t} 수정` }] })) as {
    rejected: unknown[]
  }
  expect(r.rejected).toEqual([])
  const group = section(d, '영향확인 대기').getByRole('group', { name: `${code} 변경` })
  await expect(group).toContainText('내 항목 2개')
  await expect(group.getByRole('listitem')).toHaveText([new RegExp(`PHM${t}1`), new RegExp(`PHM${t}2`)])
  await d.screenshot({ path: test.info().outputPath('home-dev1.png'), fullPage: true })
  await group.getByRole('button', { name: '2개 다 봤음 · 영향확인 완료', exact: true }).click()
  await expect(group).toHaveCount(0)
  await d.context().close()
})

test('opening an item puts it first under 최근 본 항목; a pinned one leads Mod+K on a blank box', async ({ browser }) => {
  const t = Date.now()
  const seen = await create(ba1, 'SCREEN', { code: `SHM${t}`, name: `홈 최근 화면 ${t}` })
  const pinned = await create(ba1, 'SCREEN', { code: `SHP${t}`, name: `홈 고정 화면 ${t}` })
  // A run that stopped half way leaves its pin: dev1 starts with none.
  const dev1 = await apiAs('dev1')
  for (const m of ((await dev1.get(`/api/projects/${projectId}/marks`)) as { pinned: { item: { id: number } }[] }).pinned) {
    await dev1.del(`/api/items/${m.item.id}/pin`)
  }
  const d = await signedIn(browser, 'dev1')

  await d.goto(`/items/${pinned}`)
  const pin = d.getByRole('button', { name: '고정' })
  await expect(pin).toHaveAttribute('aria-pressed', 'false')
  await pin.click()
  await expect(pin).toHaveAttribute('aria-pressed', 'true')
  await d.goto(`/items/${seen}`)
  await expect(d.getByRole('region', { name: '항목 상세' }).getByRole('heading', { level: 2 })).toContainText(`SHM${t}`)

  await d.getByRole('link', { name: '요구사항 관리', exact: true }).click()
  const recent = section(d, '최근 본 항목').getByRole('listitem')
  await expect(recent.first()).toContainText(`SHP${t}`)
  await expect(recent.first()).toContainText('고정')
  await expect(recent.filter({ hasNotText: '고정' }).first()).toContainText(`SHM${t}`)

  await d.keyboard.press('ControlOrMeta+k')
  const list = d.getByRole('listbox', { name: '검색 결과' })
  await expect(list.getByRole('presentation')).toHaveText(['고정', '최근 본 항목'])
  await expect(list.getByRole('option').first()).toContainText(`SHP${t}`)
  await d.screenshot({ path: test.info().outputPath('home-modk.png') })
  await d.keyboard.press('ArrowDown')
  await d.keyboard.press('Enter')
  await expect(d).toHaveURL(new RegExp(`/items/${seen}$`))

  await d.goto(`/items/${pinned}`)
  await d.getByRole('button', { name: '고정', pressed: true }).click()
  await expect(d.getByRole('button', { name: '고정' })).toHaveAttribute('aria-pressed', 'false')
  await d.context().close()
})

/**
 * The home's sections are `order`'s, in its order; those with nothing to do are named in one line at the end instead.
 * Gives every section name the page shows, the folded line's included.
 */
async function sectionsHold(page: Page, order: string[]): Promise<string> {
  const regions = page.getByRole('main').getByRole('region')
  await expect(regions.first()).toBeVisible()
  const names = await regions.evaluateAll((els) => els.map((e) => e.getAttribute('aria-label') ?? ''))
  const folded = names.at(-1) === '할 일 없는 칸' ? (await regions.last().textContent())! : ''
  const shown = names.filter((n) => n !== '할 일 없는 칸')
  expect(shown).toEqual(order.filter((n) => shown.includes(n)))
  for (const n of order.filter((x) => !shown.includes(x))) expect(folded).toContain(n)
  return `${shown.join(' ')} ${folded}`
}

test('admin reads the new 의견 count with its links, then the BA sections', async ({ browser }) => {
  const a = await signedIn(browser, 'admin')
  const line = section(a, '새 의견')
  await expect(line).toContainText(/새 의견 \d+건/)
  await expect(line.getByRole('link', { name: '사용 현황' })).toHaveAttribute('href', '/admin/usage')
  // the sections in their order; those with nothing to do are named in one line at the end instead (F18)
  await expect(a.getByRole('main').getByRole('region').first()).toHaveAttribute('aria-label', '새 의견')
  await sectionsHold(a, ['새 의견', '분석 대기', '보완요청 받음', '답할 댓글', '내 확인요청', '영향확인 대기', '내 담당 항목', '필수 칸 빈 항목', '최근 본 항목'])
  // The browser here blocks notifications: a short line, whose 켜는 방법 says where to allow them.
  await expect(a.getByRole('checkbox', { name: '브라우저 알림 받기' })).toHaveCount(0)
  await a.getByRole('button', { name: '켜는 방법' }).click()
  await expect(a.getByRole('note')).toHaveText('이 사이트의 알림이 차단되어 있습니다. 브라우저 설정에서 허용하세요.')
  await a.screenshot({ path: test.info().outputPath('home-admin.png'), fullPage: true })
  await a.context().close()
})
