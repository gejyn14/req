import { expect, test, type Browser, type Locator, type Page } from '@playwright/test'
import { apiAs, SEED_PASSWORD, type ApiClient } from './support'

/**
 * Each role's day by keyboard alone, with the Windows keymap (Ctrl) at 1440 px: 현업 writes and submits; a BA analyses,
 * links and asks 확인요청; a 개발자 reads a 명세 and confirms 영향확인; a PM reads 현황 and takes a 기준선. Every stop on
 * the way must show where the focus is. With WALK_LOG set, each walk's stops are printed.
 */
test.describe.configure({ mode: 'serial' })
test.use({ viewport: { width: 1440, height: 900 } })

/** With SHOTS_DIR set, the screenshots are kept there. */
const shotPath = (name: string) => (process.env.SHOTS_DIR ? `${process.env.SHOTS_DIR}/${name}.png` : test.info().outputPath(`${name}.png`))

const t = Date.now()
const tag = String(t).slice(-6)
let admin: ApiClient
let ba1: ApiClient
let biz1: ApiClient
let projectId: number
let bizId: number
const BIZ = `QK${tag} 키보드`
const before = new Map<number, number[]>()

test.beforeAll(async () => {
  admin = await apiAs('admin')
  ba1 = await apiAs('ba1')
  biz1 = await apiAs('biz1')
  projectId = ((await ba1.get('/api/projects')) as { id: number }[])[0].id
  bizId = ((await admin.post(`/api/admin/projects/${projectId}/biz`, { code: `QK${tag}`, name: BIZ })) as { id: number }).id
  const byUser = (await admin.get(`/api/admin/projects/${projectId}/user-biz`)) as Record<string, number[]>
  for (const login of ['ba1', 'biz1', 'dev1']) {
    const id = ((await (await apiAs(login)).get('/api/auth/me')) as { id: number }).id
    before.set(id, byUser[String(id)] ?? [])
    await admin.put(`/api/admin/users/${id}/biz`, { bizIds: [...before.get(id)!, bizId] })
  }
})

test.afterAll(async () => {
  for (const [id, bizIds] of before) await admin.put(`/api/admin/users/${id}/biz`, { bizIds })
})

interface Stop {
  what: string
  ring: boolean
}

/** A page on Windows: Ctrl is the modifier the keymap uses. */
async function windows(browser: Browser): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  await context.addInitScript(() => Object.defineProperty(Navigator.prototype, 'platform', { get: () => 'Win32' }))
  return context.newPage()
}

/** Signs in by keyboard: the 아이디 field has the focus, Tab to 비밀번호, Enter. */
async function signIn(page: Page, login: string) {
  await page.goto('/login')
  await expect(page.getByLabel('아이디', { exact: true })).toBeFocused()
  await page.keyboard.type(login)
  await page.keyboard.press('Tab')
  await page.keyboard.type(SEED_PASSWORD)
  await page.keyboard.press('Enter')
  await expect(page).not.toHaveURL(/\/login$/)
}

/** Where the focus is, and whether it shows: an outline, a shadow, or the grid's own active cell. */
const here = (page: Page): Promise<Stop> => page.evaluate(() => {
  const el = document.activeElement as HTMLElement | null
  if (!el || el === document.body) return { what: '(body)', ring: false }
  const role = el.getAttribute('role') ?? (el instanceof HTMLInputElement ? `input[${el.type}]` : el.tagName.toLowerCase())
  const label = el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement ? el.labels?.[0]?.textContent : null
  const name = (el.getAttribute('aria-label') ?? label ?? (el instanceof HTMLSelectElement ? '' : el.textContent) ?? '').trim().replace(/\s+/g, ' ').slice(0, 28)
  const shows = (e: Element) => {
    const cs = getComputedStyle(e)
    return (cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0) || cs.boxShadow !== 'none'
  }
  const ring = shows(el) || (el.matches('[aria-label="셀 입력"]') && !!document.querySelector('.gactive'))
    || (el.isContentEditable && !!el.closest('.rt') && shows(el.closest('.rt')!))
  return { what: `${role} ${name}`, ring }
})

class Walk {
  stops: Stop[] = []
  constructor(readonly page: Page, readonly who: string) {}

  /** Tab (or Shift+Tab) until `target` has the focus; fails with the stops on the way when it does not come. */
  async to(target: Locator, max = 60, back = false) {
    await expect(target).toBeAttached()
    const from = this.stops.length
    for (let i = 0; i <= max; i++) {
      if (await target.evaluate((el) => el === document.activeElement).catch(() => false)) return
      await this.page.keyboard.press(back ? 'Shift+Tab' : 'Tab')
      this.stops.push(await here(this.page))
    }
    throw new Error(`${this.who}: not reached in ${max} Tabs: ${this.stops.slice(from).map((s) => s.what).join(' → ')}`)
  }

  /** In a tab set or a menu: the arrow key until `target` has the focus. */
  async arrow(target: Locator, key = 'ArrowRight', max = 12) {
    for (let i = 0; i <= max; i++) {
      if (await target.evaluate((el) => el === document.activeElement).catch(() => false)) return
      await this.page.keyboard.press(key)
      this.stops.push(await here(this.page))
    }
    throw new Error(`${this.who}: ${key} did not reach it in ${max}`)
  }

  async press(key: string) {
    await this.page.keyboard.press(key)
  }

  /** The stops whose focus did not show. */
  hidden() {
    return [...new Set(this.stops.filter((s) => !s.ring).map((s) => s.what))]
  }

  report() {
    if (process.env.WALK_LOG) console.log(`${this.who}: ${this.stops.length} Tab stops\n  ${this.stops.map((s) => `${s.ring ? '' : '(no ring) '}${s.what}`).join('\n  ')}`)
    return this.stops.length
  }
}

/** From the top of a page: the first Tab is the skip link, Enter puts the focus in the page. */
async function skipToMain(w: Walk) {
  await w.press('Tab')
  w.stops.push(await here(w.page))
  await expect(w.page.getByRole('link', { name: '본문으로 건너뛰기' })).toBeFocused()
  await w.press('Enter')
  await expect(w.page.getByRole('main')).toBeFocused()
}

test('현업 writes a 요구사항 and submits it by keyboard', async ({ browser }) => {
  const page = await windows(browser)
  await signIn(page, 'biz1')
  const w = new Walk(page, '현업')
  await skipToMain(w)
  const main = page.getByRole('main')
  await w.to(main.getByRole('link', { name: '요구사항 쓰기' }))
  await w.press('Enter')
  await expect(page).toHaveURL(/\/write$/)

  const name = `키보드로 쓴 요구사항 ${tag}`
  await w.to(main.getByLabel(/^요구사항 이름/))
  await page.keyboard.type(name)
  await w.to(main.getByLabel(/^업무/))
  await page.keyboard.type(`QK${tag}`)
  await expect(main.getByLabel(/^업무/).locator('option:checked')).toHaveText(BIZ)
  await w.to(main.getByRole('textbox', { name: '요구 내용' }))
  await page.keyboard.type('월말 정산 보고서를 메일로 받고 싶습니다.')
  await w.to(main.getByRole('button', { name: '제출', exact: true }))
  await w.press('Enter')
  await expect(main.getByRole('region', { name: '제출 완료' })).toBeVisible()
  await page.screenshot({ path: shotPath('m1-walk-biz-1440') })
  w.report()
  expect(w.hidden(), 'every stop shows its focus').toEqual([])
  await page.context().close()
})

test('a BA starts the analysis, makes the linked BA 요구사항 and asks 확인요청 by keyboard', async ({ browser }) => {
  const name = `키보드 분석 ${tag}`
  const r = (await biz1.post(`/api/projects/${projectId}/batch`, {
    creates: [{ type: 'BIZ_REQ', values: { biz: bizId, name, 'fields.content': '월말에 정산 보고서를 받고 싶습니다.' } }],
  })) as { createdIds: number[] }
  const req = r.createdIds[0]
  await biz1.post(`/api/items/${req}/flow`, { action: 'SUBMIT', seenStatus: null })

  const page = await windows(browser)
  await signIn(page, 'ba1')
  const w = new Walk(page, 'BA')
  await skipToMain(w)
  const main = page.getByRole('main')
  await w.to(main.getByRole('region', { name: '분석 대기' }).getByRole('link', { name: new RegExp(name) }), 120)
  await w.press('Enter')
  await expect(page).toHaveURL(new RegExp(`/items/${req}`))

  const strip = main.getByRole('region', { name: '진행' })
  await w.to(strip.getByRole('button', { name: '분석 시작' }))
  await w.press('Enter')
  await expect(strip.getByLabel('상태')).toHaveText('분석중')
  // a tab set is one Tab stop: the chosen tab, then the arrows
  await w.to(main.getByRole('tab', { name: '정보' }))
  await w.arrow(main.getByRole('tab', { name: '연결' }))
  await w.press('Enter')
  await w.to(main.getByRole('button', { name: 'BA 요구사항 만들기' }))
  await w.press('Enter')
  await expect.poll(() => Number(new URL(page.url()).pathname.split('/')[2])).not.toBe(req)

  const form = main.getByRole('form', { name: '정보' })
  await w.to(form.getByRole('textbox', { name: '요구사항', exact: true }))
  await page.keyboard.type('월말 마감 다음 날 09시에 정산 보고서를 메일로 보낸다.')
  const ask = main.getByRole('region', { name: '진행' }).getByRole('button', { name: '확인요청', exact: true })
  await expect(ask).toBeEnabled()
  await w.to(ask, 60, true)
  await w.press('Enter')
  const dialog = page.getByRole('dialog', { name: '확인요청' })
  await expect(dialog).toBeVisible()
  await w.to(dialog.getByRole('textbox', { name: /한마디/ }))
  await page.keyboard.type('열 순서를 봐 주세요')
  await w.press('Control+Enter')
  await expect(dialog).toBeHidden()
  await expect(main.getByRole('region', { name: '진행' }).getByLabel('상태')).toHaveText('확인요청')
  w.report()
  expect(w.hidden(), 'every stop shows its focus').toEqual([])
  await page.context().close()
})

test('a 개발자 reads a 프로그램\'s 명세 and confirms its 영향확인 by keyboard', async ({ browser }) => {
  const made = async (type: string, values: Record<string, unknown>, parentId?: number) => {
    const res = (await ba1.post(`/api/projects/${projectId}/batch`, { creates: [{ type, parentId, values: { biz: bizId, ...values } }] })) as {
      createdIds: number[]; rejected: unknown[]
    }
    expect(res.rejected).toEqual([])
    return res.createdIds[0]
  }
  const program = await made('PROGRAM', { code: `PK${tag}`, name: `키보드 프로그램 ${tag}`, owner: 'dev1' })
  const table = await made('TABLE', { code: `TK${tag}`, name: `키보드 테이블 ${tag}`, origin: 'NEW' })
  await made('TABLE_COLUMN', { code: 'GRADE_CD', name: '등급 코드' }, table)
  const ba = await made('BA_REQ', { name: `키보드 명세 ${tag}`, 'fields.content': '등급별 한도를 보여준다.' })
  await ba1.post('/api/links', { type: 'REQ_ITEM', fromId: ba, toId: program, attrs: {} })
  await ba1.post('/api/links', { type: 'USES', fromId: program, toId: table, attrs: { crud: 'R' } })
  await ba1.post(`/api/projects/${projectId}/batch`, { edits: [{ itemId: table, field: 'name', value: `키보드 테이블 ${tag} 수정` }] })

  const page = await windows(browser)
  await signIn(page, 'dev1')
  const w = new Walk(page, '개발자')
  // Ctrl+K: the search box, the 프로그램 by its code, Enter opens it
  await w.press('Control+k')
  await expect(page.getByRole('combobox', { name: '검색' })).toBeFocused()
  await page.keyboard.type(`PK${tag}`)
  await expect(page.getByRole('option', { name: new RegExp(`PK${tag}`) }).first()).toBeVisible()
  await w.press('Enter')
  await expect(page).toHaveURL(new RegExp(`/items/${program}`))
  const main = page.getByRole('main')
  await w.to(main.getByRole('link', { name: '명세' }))
  await w.press('Enter')
  await expect(page).toHaveURL(new RegExp(`/items/${program}/spec$`))
  await expect(main.getByRole('region', { name: 'BA 요구사항' })).toContainText('등급별 한도를 보여준다.')
  const tables = main.getByRole('region', { name: '테이블' })
  await w.to(tables.getByRole('button', { name: `TK${tag} 펼치기` }))
  await w.press('Enter')
  await expect(tables.getByRole('table', { name: `TK${tag} 컬럼` })).toBeVisible()

  await w.press('Control+k')
  await page.keyboard.type(`PK${tag}`)
  await expect(page.getByRole('option', { name: new RegExp(`PK${tag}`) }).first()).toBeVisible()
  await w.press('Enter')
  await expect(page).toHaveURL(new RegExp(`/items/${program}$`))
  const why = main.getByRole('region', { name: '진행' }).getByRole('group', { name: '영향확인 필요' })
  await expect(why).toBeVisible()
  await w.to(why.getByRole('button', { name: '영향확인 완료', exact: true }))
  await w.press('Enter')
  await expect(why).toHaveCount(0)
  w.report()
  expect(w.hidden(), 'every stop shows its focus').toEqual([])
  await page.context().close()
})

test('a PM reads 현황 and takes a 기준선 by keyboard', async ({ browser }) => {
  const page = await windows(browser)
  await signIn(page, 'pm1')
  const w = new Walk(page, 'PM')
  const nav = page.getByRole('navigation', { name: '목록' })
  // a PM's day starts on 현황
  await expect(page).toHaveURL(/\/status/)
  const main = page.getByRole('main')
  await expect(main.getByRole('table').first()).toBeVisible()
  await skipToMain(w)
  await w.to(main.getByRole('table').first().getByRole('link').first())
  await w.to(nav.getByRole('link', { name: '기준선', exact: true }), 200, true)
  await w.press('Enter')
  await expect(page).toHaveURL(/\/baselines$/)
  const name = `키보드 기준선 ${tag}`
  await w.to(main.getByLabel('새 기준선 이름'))
  await w.press('Control+a')
  await page.keyboard.type(name)
  await w.to(main.getByRole('button', { name: '기준선 만들기' }))
  await w.press('Enter')
  await expect(main.getByRole('table', { name: '기준선 목록' }).getByRole('row', { name: new RegExp(name) })).toBeVisible()
  w.report()
  expect(w.hidden(), 'every stop shows its focus').toEqual([])
  await page.context().close()
})
