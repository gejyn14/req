import { expect, test, type Page } from '@playwright/test'
import { apiAs, BASE_URL, loginAs, type ApiClient } from './support'

test.describe.configure({ mode: 'serial' })

interface Node {
  type: string
  attrs?: Record<string, unknown>
  content?: Node[]
}

interface Item {
  id: number
  code: string
  status: string
  bizId: number
  fields: { content?: { doc: Node; text: string }; requester_dept?: string }
}

let biz1: ApiClient
let ba1: ApiClient
let projectId: number
let mgId: number

test.beforeAll(async () => {
  biz1 = await apiAs('biz1')
  ba1 = await apiAs('ba1')
  projectId = ((await biz1.get('/api/projects')) as { id: number }[])[0].id
  mgId = ((await biz1.get(`/api/projects/${projectId}/biz`)) as { id: number; code: string }[]).find((b) => b.code === 'MG')!.id
})

/** Two random Hangul syllables: a word no other test data holds, so the requirement it names is the nearest one. */
function syllables(): string {
  const one = () => String.fromCharCode(0xac00 + Math.floor(Math.random() * 11172))
  return one() + one()
}

/** Puts a 40×30 PNG on the clipboard, as a screenshot tool does (an image, no text). */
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

const nodes = (n: Node): Node[] => [n, ...(n.content ?? []).flatMap(nodes)]

test('biz1 writes on 요구사항 쓰기: the requirement like it shows as the name is typed, a pasted screenshot saves it, 제출 sends it, ba1 finds it in 분석 대기', async ({ browser }) => {
  const tag = syllables() + syllables()
  const existing = `증거금 한도 초과 알림 ${tag}`
  const made = (await ba1.post(`/api/projects/${projectId}/batch`, {
    creates: [{ type: 'BA_REQ', values: { name: existing, biz: mgId, 'fields.content': '한도를 넘으면 담당자에게 문자로 알린다.' } }],
  })) as { createdIds: number[]; rejected: unknown[] }
  expect(made.rejected).toEqual([])
  const existingCode = ((await ba1.get(`/api/items/${made.createdIds[0]}`)) as Item).code
  // another person's 작성중 is no one's requirement yet and stays out of 비슷한 요구사항: this one is asked of biz1
  const biz1Id = ((await biz1.get('/api/auth/me')) as { id: number }).id
  await ba1.post(`/api/items/${made.createdIds[0]}/flow`, { action: 'REQUEST_CONFIRM', seenStatus: null, recipients: [biz1Id] })

  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE_URL })
  const page = await context.newPage()
  await loginAs(page, 'biz1')
  await page.goto('/')
  const main = page.getByRole('main')
  await main.getByRole('link', { name: '요구사항 쓰기' }).click()
  await expect(page).toHaveURL(/\/write$/)

  const name = `증거금 한도 초과 시 알림 ${tag}`
  await main.getByLabel(/^요구사항 이름/).fill(name)
  const similar = main.getByRole('complementary', { name: '비슷한 요구사항' })
  const hit = similar.getByRole('button', { name: new RegExp(existingCode) })
  await expect(hit).toBeVisible()
  await expect(hit).toContainText(existing)
  await expect(hit).toContainText('BA 요구사항')
  await expect(hit).toContainText('확인요청 · 증거금')

  // The similar one opens in 상세 beside the editor; 닫기 brings the list back.
  await hit.click()
  const drawer = main.getByRole('complementary', { name: '항목 상세' })
  await expect(drawer.getByRole('heading', { level: 3 })).toContainText(existingCode)
  await drawer.getByRole('button', { name: '닫기' }).click()
  await expect(similar).toBeVisible()

  await main.getByLabel(/^업무/).selectOption({ label: '증거금' })
  await main.getByLabel(/^요청 부서/).fill('증거금운영팀')
  const body = main.getByRole('textbox', { name: '요구 내용' })
  await body.click()
  await page.keyboard.type('한도를 넘으면 담당자와 팀장에게 바로 알려 주세요.')
  await page.keyboard.press('Enter')
  await screenshotOnClipboard(page)
  await page.keyboard.press('ControlOrMeta+v')
  await expect(body.locator('img')).toHaveCount(1)
  // The picture needed the requirement to exist: the page saved it first and moved to it.
  await expect(page).toHaveURL(/\/write\/\d+$/)
  const id = Number(new URL(page.url()).pathname.split('/').pop())

  for (const width of [1440, 1280]) {
    await page.setViewportSize({ width, height: 900 })
    await page.screenshot({ path: test.info().outputPath(`composer-${width}.png`) })
  }

  await main.getByRole('button', { name: '제출', exact: true }).click()
  const done = main.getByRole('region', { name: '제출 완료' })
  await expect(done).toContainText('BA가 분석합니다. 확인요청이 오면 내 할 일에 나타납니다.')
  await expect(done.getByRole('button', { name: '새 요구사항 쓰기' })).toBeVisible()

  const saved = (await biz1.get(`/api/items/${id}`)) as Item
  expect([saved.status, saved.bizId, saved.fields.requester_dept]).toEqual(['제출', mgId, '증거금운영팀'])
  expect(saved.fields.content!.text).toBe('한도를 넘으면 담당자와 팀장에게 바로 알려 주세요.')
  expect(String(nodes(saved.fields.content!.doc).find((n) => n.type === 'image')?.attrs?.src)).toMatch(/^attachment:\d+$/)

  // In the 현업 요구사항 list it reads 제출 (moved to the top, where the grid has it drawn).
  await biz1.post(`/api/projects/${projectId}/batch`, { moves: [{ itemId: id, afterId: null }] })
  await page.goto('/lists/BIZ_REQ')
  await expect(page.locator('section.listpage[data-live="true"]')).toBeVisible()
  const grid = page.getByRole('grid', { name: '현업 요구사항' })
  const cell = grid.locator('[role=gridcell][data-col="name"]', { hasText: name })
  await expect(cell).toBeVisible()
  const row = await cell.getAttribute('data-r')
  await expect(grid.locator(`[role=gridcell][data-r="${row}"][data-col="status"]`)).toHaveText('제출')
  await context.close()

  const b = await (await browser.newContext()).newPage()
  await loginAs(b, 'ba1')
  await b.goto('/')
  const analyse = b.getByRole('main').getByRole('region', { name: '분석 대기' })
  await expect(analyse.getByRole('listitem').filter({ hasText: name })).toContainText('최현업 제출')
  await b.context().close()
})

test('a draft goes on from 내 할 일 with 작성 계속, and the composer keeps its text; a viewer has no 요구사항 쓰기', async ({ page }) => {
  const name = `이어 쓰기 ${syllables()}${syllables()}`
  const r = (await biz1.post(`/api/projects/${projectId}/batch`, { creates: [{ type: 'BIZ_REQ', values: { name, biz: mgId, 'fields.content': '처음 쓴 내용' } }] })) as {
    createdIds: number[]
  }
  const id = r.createdIds[0]
  await loginAs(page, 'biz1')
  await page.goto('/')
  const mine = page.getByRole('main').getByRole('region', { name: '내 요구사항 진행' })
  await mine.getByRole('listitem').filter({ hasText: name }).getByRole('link', { name: '작성 계속' }).click()
  await expect(page).toHaveURL(new RegExp(`/write/${id}$`))
  const main = page.getByRole('main')
  await expect(main.getByLabel(/^요구사항 이름/)).toHaveValue(name)
  await expect(main.getByRole('textbox', { name: '요구 내용' })).toHaveText('처음 쓴 내용')
  await main.getByLabel(/^요구사항 이름/).fill(`${name} 고침`)
  await expect(main.getByRole('button', { name: '저장', exact: true })).toHaveCount(0)
  // no 저장 to press: it saves itself a moment after typing stops
  await expect(main.locator('.wactions').getByRole('status')).toHaveText(/^저장됨/)
  expect(((await biz1.get(`/api/items/${id}`)) as { name: string }).name).toBe(`${name} 고침`)

  await page.context().clearCookies()
  await loginAs(page, 'viewer1')
  await page.goto('/')
  await expect(page.getByRole('main').getByRole('region').first()).toBeVisible()
  await expect(page.getByRole('link', { name: '요구사항 쓰기' })).toHaveCount(0)
  await page.goto('/lists/BIZ_REQ')
  await expect(page.locator('section.listpage[data-live="true"]')).toBeVisible()
  await expect(page.getByRole('link', { name: '요구사항 쓰기' })).toHaveCount(0)
})

test('on a 1280×610 office screen 제출 is on screen when 요구사항 쓰기 opens, and stays there however long the text', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 610 })
  await loginAs(page, 'biz1')
  await page.goto('/write')
  const card = page.getByRole('region', { name: '요구사항 쓰기' })
  const submit = card.getByRole('button', { name: '제출', exact: true })
  const onScreen = async () => {
    const box = (await submit.boundingBox())!
    return box.y >= 0 && box.y + box.height <= 610
  }
  await expect(submit).toBeVisible()
  expect(await onScreen(), 'at first').toBe(true)
  await card.getByRole('textbox', { name: '요구 내용' }).click()
  for (let i = 0; i < 25; i++) await page.keyboard.press('Enter')
  expect(await onScreen(), 'after 25 lines').toBe(true)
})
