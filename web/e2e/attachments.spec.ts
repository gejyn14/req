import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test'
import { apiAs, BASE_URL, loginAs, showColumn, type ApiClient } from './support'

test.describe.configure({ mode: 'serial' })

let ba1: ApiClient
let projectId: number

test.beforeAll(async () => {
  ba1 = await apiAs('ba1')
  projectId = ((await ba1.get('/api/projects')) as { id: number }[])[0].id
})

interface Attachment {
  id: number
  fileName: string
  contentType: string
}

/** A new item made through the API, moved to the top of its list: row 0. */
async function topItem(api: ApiClient, type: string, name: string): Promise<number> {
  const r = (await api.post(`/api/projects/${projectId}/batch`, { creates: [{ type, values: { name } }] })) as {
    createdIds: (number | null)[]
    rejected: unknown[]
  }
  expect(r.rejected).toEqual([])
  const id = r.createdIds[0]!
  await api.post(`/api/projects/${projectId}/batch`, { moves: [{ itemId: id, afterId: null }] })
  return id
}

/** A browser context whose pages may read and write the clipboard (a screenshot tool's image lands there). */
async function clipboardContext(context: BrowserContext): Promise<BrowserContext> {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE_URL })
  return context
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

async function openScreens(page: Page): Promise<Locator> {
  await page.goto('/lists/SCREEN')
  await expect(page.locator('section.listpage[data-live="true"]')).toBeVisible()
  const grid = page.getByRole('grid', { name: '화면' })
  await expect(grid).toBeVisible()
  return grid
}

async function cell(page: Page, row: number, label: string): Promise<Locator> {
  const key = await page.getByRole('columnheader', { name: label, exact: true }).first().getAttribute('data-col')
  return page.locator(`[role=gridcell][data-r="${row}"][data-col="${key}"]`).first()
}

/** The width the browser decoded an image at: it loaded, and is the picture uploaded. */
const naturalWidth = (img: Locator) => img.evaluate((el: HTMLImageElement) => el.naturalWidth)

test('a screenshot pasted on a row attaches to its item: 첨부 shows 1 (live for others) and the 첨부 tab its thumbnail', async ({ browser }) => {
  const name = `첨부 화면 ${Date.now()}`
  const id = await topItem(ba1, 'SCREEN', name)
  const a = await (await clipboardContext(await browser.newContext())).newPage()
  const b = await (await browser.newContext()).newPage()
  await loginAs(a, 'ba1')
  await loginAs(b, 'dev1')
  await openScreens(a)
  await openScreens(b)
  await expect(await cell(a, 0, '화면명')).toHaveText(name)
  // Both show 첨부 (hidden at first); End brings the last column in.
  await showColumn(a, '화면명', '첨부')
  await showColumn(b, '화면명', '첨부')
  await (await cell(b, 0, '화면명')).click()
  await b.keyboard.press('End')
  const seenByB = await cell(b, 0, '첨부')
  await expect(seenByB).toHaveText('')

  await screenshotOnClipboard(a)
  await (await cell(a, 0, '화면명')).click()
  await a.keyboard.press('ControlOrMeta+V')
  await expect(a.getByText(/스크린샷 \d{4}-\d{2}-\d{2} \d{6}\.png 파일을 첨부했습니다\./)).toBeVisible()
  await expect(await cell(a, 0, '화면명')).toHaveText(name) // the cell is left as it was
  await a.keyboard.press('End')
  await expect(await cell(a, 0, '첨부')).toHaveText('1')
  await expect(seenByB).toHaveText('1', { timeout: 2000 })

  const files = (await ba1.get(`/api/items/${id}/attachments`)) as Attachment[]
  expect(files).toHaveLength(1)
  expect(files[0].contentType).toBe('image/png')
  expect(files[0].fileName).toMatch(/^스크린샷 \d{4}-\d{2}-\d{2} \d{6}\.png$/)

  // The 첨부 tab: its count, the file with a lazy thumbnail; the thumbnail opens it full size, Esc closes only that.
  await a.keyboard.press('ControlOrMeta+Enter')
  const drawer = a.getByRole('region', { name: '항목 상세' })
  const tab = drawer.getByRole('tab', { name: /첨부/ })
  await expect(tab).toHaveText('첨부 1')
  await tab.click()
  const list = drawer.getByRole('list', { name: '첨부 파일 목록' })
  await expect(list.getByRole('button', { name: `${files[0].fileName} 열기` })).toBeVisible()
  await expect(list).toContainText('김민준')
  const thumb = list.locator('.attthumb img')
  await expect(thumb).toHaveAttribute('loading', 'lazy')
  await expect.poll(() => naturalWidth(thumb)).toBe(40)
  await list.locator('.attthumb').click()
  const viewer = a.getByRole('dialog', { name: files[0].fileName })
  await expect.poll(() => naturalWidth(viewer.getByRole('img'))).toBe(40)
  await a.keyboard.press('Escape')
  await expect(viewer).toBeHidden()
  await expect(drawer).toBeVisible()
})

test('현업 attaches to an own 요구사항: a paste right after opening 첨부, files picked at once, a drop beside the zone', async ({ browser }) => {
  const biz1 = await apiAs('biz1')
  const name = `현업 첨부 ${Date.now()}`
  const id = await topItem(biz1, 'BIZ_REQ', name)
  const page = await (await clipboardContext(await browser.newContext({ acceptDownloads: true }))).newPage()
  await loginAs(page, 'biz1')
  await page.goto(`/items/${id}`)
  const detail = page.getByRole('region', { name: '항목 상세' })

  // Screenshot, 첨부, Ctrl+V: the paste attaches although the focus is on the tab just clicked.
  await screenshotOnClipboard(page)
  await detail.getByRole('tab', { name: '첨부' }).click()
  const tab = detail.getByRole('region', { name: '첨부 파일' })
  await expect(tab.getByText(/파일을 끌어다 놓거나 붙여넣기/)).toBeVisible()
  await page.keyboard.press('ControlOrMeta+V')
  const list = tab.getByRole('list', { name: '첨부 파일 목록' })
  await expect(list.getByRole('button', { name: /^스크린샷 \d{4}-\d{2}-\d{2} \d{6}\.png 열기$|^image\.png 열기$/ })).toBeVisible()
  await expect(list.getByRole('listitem')).toHaveCount(1)

  await tab.getByLabel('파일 선택', { exact: true }).setInputFiles([
    { name: '화면 설명서.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n%%EOF\n') },
    { name: '요구 정의.hwp', mimeType: 'application/x-hwp', buffer: Buffer.from('HWP Document File') },
  ])
  await expect(list.getByRole('listitem')).toHaveCount(3)
  await expect(list).toContainText('최현업')
  await expect(detail.getByRole('tab', { name: /첨부/ })).toHaveText('첨부 3')

  // A drop beside the zone (on the tab's margin) still attaches; a file dropped where nothing takes it (the panel's
  // header) is refused, so the browser never opens it and the page stays.
  const near = await page.evaluateHandle(() => {
    const dt = new DataTransfer()
    dt.items.add(new File(['여백에 놓은 파일'], '여백.txt', { type: 'text/plain' }))
    return dt
  })
  const margin = tab.getByText('삭제된 파일', { exact: true })
  await margin.dispatchEvent('dragover', { dataTransfer: near })
  await margin.dispatchEvent('drop', { dataTransfer: near })
  await expect(list.getByRole('button', { name: '여백.txt 열기' })).toBeVisible()
  await expect(list.getByRole('listitem')).toHaveCount(4)
  const refused = await page.evaluate(() => {
    const dt = new DataTransfer()
    dt.items.add(new File(['%PDF-1.4'], '빗나감.pdf', { type: 'application/pdf' }))
    const header = document.querySelector('.dhead')!
    const over = new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true })
    const drop = new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true })
    header.dispatchEvent(over)
    header.dispatchEvent(drop)
    return { over: over.defaultPrevented, effect: dt.dropEffect, drop: drop.defaultPrevented }
  })
  expect(refused).toEqual({ over: true, effect: 'none', drop: true })
  await expect(page).toHaveURL(new RegExp(`/items/${id}\\?tab=attachments$`))

  const downloading = page.waitForEvent('download')
  await list.getByRole('button', { name: '요구 정의.hwp 열기' }).click()
  expect((await downloading).suggestedFilename()).toBe('요구 정의.hwp')

  // The PDF opens in a window of its own, served inline under its Korean name (the headless browser may save it instead).
  const requested = page.context().waitForEvent('request', (r) => /\/api\/attachments\/\d+$/.test(r.url()))
  const opening = page.waitForEvent('popup')
  await list.getByRole('button', { name: '화면 설명서.pdf 열기' }).click()
  const popup = await opening
  const headers = (await (await requested).response())!.headers()
  expect(headers['content-type']).toBe('application/pdf')
  expect(headers['content-disposition']).toBe(
    'inline; filename="__ ___.pdf"; filename*=UTF-8\'\'%ED%99%94%EB%A9%B4%20%EC%84%A4%EB%AA%85%EC%84%9C.pdf')
  expect(headers['x-content-type-options']).toBe('nosniff')
  await popup.close()

  // 삭제, then 삭제된 파일 and 복원.
  await list.getByRole('listitem').filter({ hasText: '요구 정의.hwp' }).getByRole('button', { name: '삭제' }).click()
  await expect(list.getByRole('listitem')).toHaveCount(3)
  await tab.getByRole('checkbox', { name: '삭제된 파일' }).check()
  const removed = tab.getByRole('list', { name: '삭제된 파일 목록' })
  await removed.getByRole('listitem').filter({ hasText: '요구 정의.hwp' }).getByRole('button', { name: '복원' }).click()
  await expect(list.getByRole('listitem')).toHaveCount(4)

  // 이력 reads what happened to the files, with no 되돌리기 on those rows.
  await detail.getByRole('tab', { name: '이력' }).click()
  const history = detail.getByRole('table', { name: '변경 이력' })
  await expect(history.getByRole('row').filter({ hasText: '첨부 복원' })).toContainText('요구 정의.hwp')
  await expect(history.getByRole('row').filter({ hasText: '첨부 삭제' })).toContainText('요구 정의.hwp')
  await expect(history.getByRole('row').filter({ hasText: '첨부 추가' })).toHaveCount(4)
  await expect(history.getByRole('row').filter({ hasText: '첨부' }).getByRole('button', { name: '되돌리기' })).toHaveCount(0)
})

test('a screenshot pasted into a new comment goes up with it and shows as a thumbnail in the thread', async ({ browser }) => {
  const name = `댓글 첨부 ${Date.now()}`
  const id = await topItem(ba1, 'SCREEN', name)
  const page = await (await clipboardContext(await browser.newContext())).newPage()
  await loginAs(page, 'ba1')
  await page.goto(`/items/${id}`)
  const detail = page.getByRole('region', { name: '항목 상세' })
  await detail.getByRole('tab', { name: '댓글' }).click()
  await detail.getByRole('button', { name: '댓글 쓰기' }).click()
  const box = detail.getByRole('textbox', { name: '새 댓글' })
  await screenshotOnClipboard(page)
  await box.focus()
  await page.keyboard.press('ControlOrMeta+V')
  const staged = detail.getByRole('list', { name: '첨부할 파일' })
  await expect(staged.getByRole('listitem')).toHaveCount(1)
  await box.fill('화면 캡처 첨부합니다')
  await page.keyboard.press('ControlOrMeta+Enter')
  const thread = detail.getByRole('article', { name: '댓글 스레드 · 행 전체' })
  await expect(thread).toContainText('화면 캡처 첨부합니다')
  const thumb = thread.getByRole('list', { name: '댓글 첨부 파일' }).locator('img')
  await expect.poll(() => naturalWidth(thumb)).toBe(40)
  // A comment's file is not the item's (첨부 stays empty), but the item's 이력 records it.
  expect((await ba1.get(`/api/items/${id}/attachments`)) as Attachment[]).toEqual([])
  const fileName = (await thread.getByRole('list', { name: '댓글 첨부 파일' }).getByRole('button', { name: / 열기$/ }).textContent())!
  await detail.getByRole('tab', { name: '이력' }).click()
  const row = detail.getByRole('table', { name: '변경 이력' }).getByRole('row').filter({ hasText: '댓글 첨부 추가' })
  await expect(row).toContainText(fileName)
  await expect(row.getByRole('button', { name: '되돌리기' })).toHaveCount(0)
})
