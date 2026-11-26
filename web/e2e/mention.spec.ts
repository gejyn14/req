import { expect, test, type Browser, type CDPSession, type Locator, type Page } from '@playwright/test'
import { apiAs, loginAs, type ApiClient } from './support'

test.describe.configure({ mode: 'serial' })

interface Node {
  type: string
  attrs?: Record<string, unknown>
  content?: Node[]
}

let ba1: ApiClient
let dev1: ApiClient
let projectId: number
let mgId: number
let dev1Id: number
const t = Date.now()

test.beforeAll(async () => {
  ba1 = await apiAs('ba1')
  dev1 = await apiAs('dev1')
  projectId = ((await ba1.get('/api/projects')) as { id: number }[])[0].id
  mgId = ((await ba1.get(`/api/projects/${projectId}/biz`)) as { id: number; code: string }[]).find((b) => b.code === 'MG')!.id
  dev1Id = ((await dev1.get('/api/auth/me')) as { id: number }).id
})

async function create(type: string, values: Record<string, unknown>): Promise<{ id: number; code: string }> {
  const r = (await ba1.post(`/api/projects/${projectId}/batch`, { creates: [{ type, values: { biz: mgId, ...values } }] })) as {
    createdIds: (number | null)[]
    rejected: unknown[]
  }
  expect(r.rejected).toEqual([])
  const id = r.createdIds[0]!
  return { id, code: ((await ba1.get(`/api/items/${id}`)) as { code: string }).code }
}

/** Two random Hangul syllables: a name no other test data holds. */
function syllables(): string {
  const one = () => String.fromCharCode(0xac00 + Math.floor(Math.random() * 11172))
  return one() + one()
}

/**
 * Types as a Hangul IME does: each step is the composition so far (ㄹ, 로), and a syllable is committed when the next
 * one starts. The editor sees composition events, not key presses.
 */
async function imeType(cdp: CDPSession, syllablesInSteps: string[][]): Promise<void> {
  for (const steps of syllablesInSteps) {
    for (const s of steps) await cdp.send('Input.imeSetComposition', { text: s, selectionStart: s.length, selectionEnd: s.length })
    await cdp.send('Input.insertText', { text: steps.at(-1)! })
  }
}

const bell = (page: Page) => page.locator('.bell').getByRole('button', { name: /^알림/ })

async function signedIn(browser: Browser, login: string): Promise<Page> {
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage()
  await loginAs(page, login)
  return page
}

const detail = (page: Page): Locator => page.getByRole('main').getByRole('region', { name: '항목 상세' })
const nodes = (n: Node): Node[] => [n, ...(n.content ?? []).flatMap(nodes)]

test('ba1 names a 화면 with # (Korean IME) and dev1 with @; dev1 hears of it, the 화면 shows where it is mentioned, a rename shows in the chip', async ({ browser }, info) => {
  const word = syllables()
  const screenName = `${word}로그인 화면 ${t}`
  const screen = await create('SCREEN', { name: screenName })
  const ba = await create('BA_REQ', { name: `멘션 요구 ${t}` })
  await dev1.post(`/api/projects/${projectId}/notifications/read-all`)

  const page = await signedIn(browser, 'ba1')
  await page.goto(`/items/${ba.id}`)
  const body = detail(page).getByRole('textbox', { name: '요구사항', exact: true })
  await body.click()
  await page.keyboard.type('반영 화면 ')
  await page.keyboard.type('#')
  const cdp = await page.context().newCDPSession(page)
  await imeType(cdp, [...word].map((c) => [c]).concat([['ㄹ', '로'], ['ㄱ', '그']]))
  const picker = page.getByRole('listbox', { name: '항목 선택' })
  const option = picker.getByRole('option').filter({ hasText: screen.code })
  await expect(option).toContainText(screenName)
  await expect(option).toContainText('화면')
  await expect(option).toContainText('작성중')
  await page.screenshot({ path: info.outputPath('mention-picker-1440.png') })
  await page.keyboard.press('Enter')
  await expect(picker).toHaveCount(0)
  const chip = body.getByRole('link', { name: new RegExp(screen.code) })
  await expect(chip).toContainText(screenName)
  await expect(chip.locator('.tstatus')).toHaveText('작성중')

  await page.keyboard.type('확인 @박개')
  const people = page.getByRole('listbox', { name: '사용자 선택' })
  await expect(people.getByRole('option').first()).toContainText('박개발')
  await page.keyboard.press('Enter')
  await expect(body.getByText('@박개발')).toBeVisible()
  await page.keyboard.type('님')
  await detail(page).getByLabel('요구사항명', { exact: true }).click() // leaving the body saves it

  await expect.poll(async () => ((await ba1.get(`/api/items/${ba.id}`)) as { fields: { content?: { text: string } } }).fields.content?.text)
    .toBe(`반영 화면 #${screen.code} ${screenName} 확인 @박개발 님`)
  const doc = ((await ba1.get(`/api/items/${ba.id}`)) as { fields: { content: { doc: Node } } }).fields.content.doc
  expect(nodes(doc).filter((n) => n.type.endsWith('Mention')).map((n) => [n.type, n.attrs!.id])).toEqual([
    ['itemMention', screen.id], ['userMention', dev1Id],
  ])
  await page.screenshot({ path: info.outputPath('mention-chips-1440.png') })

  const d = await signedIn(browser, 'dev1')
  await expect(bell(d)).toHaveAccessibleName('알림 1건 읽지 않음')
  await bell(d).click()
  const note = d.getByRole('dialog', { name: '알림' }).getByRole('listitem').first()
  await expect(note).toContainText('김민준님이 본문에서 언급했습니다')
  await expect(note).toContainText(`멘션 요구 ${t}`)
  await note.getByRole('button').click()
  await expect(d).toHaveURL(new RegExp(`/items/${ba.id}$`))
  await expect(detail(d).getByRole('textbox', { name: '요구사항', exact: true }).getByRole('link', { name: new RegExp(screen.code) })).toBeVisible()

  await d.goto(`/items/${screen.id}`)
  await detail(d).getByRole('tab', { name: '연결' }).click()
  const by = detail(d).getByRole('list', { name: '언급된 곳' }).getByRole('listitem')
  await expect(by).toHaveCount(1)
  await expect(by).toContainText(ba.code)
  await expect(by).toContainText('요구사항')
  await d.context().close()

  const renamed = `${word}통합 로그인 화면 ${t}`
  const r = (await ba1.post(`/api/projects/${projectId}/batch`, { edits: [{ itemId: screen.id, field: 'name', value: renamed }] })) as { rejected: unknown[] }
  expect(r.rejected).toEqual([])
  await page.reload()
  await expect(detail(page).getByRole('textbox', { name: '요구사항', exact: true }).getByRole('link', { name: new RegExp(screen.code) })).toContainText(renamed)
  await page.context().close()
})
