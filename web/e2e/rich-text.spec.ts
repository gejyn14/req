import { expect, test, type Locator, type Page } from '@playwright/test'
import { apiAs, BASE_URL, loginAs, type ApiClient } from './support'

test.describe.configure({ mode: 'serial' })

interface Node {
  type: string
  attrs?: Record<string, unknown>
  content?: Node[]
}

interface Item {
  id: number
  fields: { content?: { doc: Node; text: string } }
}

let biz1: ApiClient
let projectId: number
let mgId: number
let id: number
let word: string

test.beforeAll(async () => {
  biz1 = await apiAs('biz1')
  projectId = ((await biz1.get('/api/projects')) as { id: number }[])[0].id
  mgId = ((await biz1.get(`/api/projects/${projectId}/biz`)) as { id: number; code: string }[]).find((b) => b.code === 'MG')!.id
})

/** Two random Hangul syllables: a substring no other test data holds. */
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

async function openItem(page: Page): Promise<Locator> {
  await page.goto(`/items/${id}`)
  const panel = page.getByRole('main').getByRole('region', { name: '항목 상세' })
  await expect(panel.getByRole('form', { name: '정보' })).toBeVisible()
  return panel
}

test('a 현업 writes a body with a heading, a list and a pasted screenshot: it shows after a reload, the file is in 첨부, the grid shows its text', async ({ browser }) => {
  word = `한도${syllables()}`
  const name = `리치 본문 ${Date.now()}`
  const r = (await biz1.post(`/api/projects/${projectId}/batch`, { creates: [{ type: 'BIZ_REQ', values: { name, biz: mgId } }] })) as {
    createdIds: number[]
    rejected: unknown[]
  }
  expect(r.rejected).toEqual([])
  id = r.createdIds[0]
  await biz1.post(`/api/projects/${projectId}/batch`, { moves: [{ itemId: id, afterId: null }] })

  const context = await browser.newContext()
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE_URL })
  const page = await context.newPage()
  await loginAs(page, 'biz1')
  const panel = await openItem(page)
  const body = panel.getByRole('textbox', { name: '요구 내용' })
  await expect(panel.getByRole('toolbar', { name: '서식' })).toBeVisible()
  await body.click()
  // Markdown shortcuts from the starter kit: "## " is a heading, "- " a list item; Enter twice leaves the list.
  await page.keyboard.type('## 증거금 한도')
  await page.keyboard.press('Enter')
  await page.keyboard.type(`- 1회 ${word} 1억 원`)
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  await screenshotOnClipboard(page)
  await page.keyboard.press('ControlOrMeta+v')
  await expect(body.locator('img')).toHaveCount(1)
  await panel.getByLabel('요구사항명', { exact: true }).click() // leaving the body saves it

  await expect.poll(async () => ((await biz1.get(`/api/items/${id}`)) as Item).fields.content?.text).toBe(`증거금 한도\n1회 ${word} 1억 원`)
  const doc = ((await biz1.get(`/api/items/${id}`)) as Item).fields.content!.doc
  // the line after a pasted screenshot, where more text goes (F33)
  expect(doc.content!.map((n) => n.type)).toEqual(['heading', 'bulletList', 'image', 'paragraph'])
  const src = String(nodes(doc).find((n) => n.type === 'image')!.attrs!.src)
  expect(src).toMatch(/^attachment:\d+$/)
  const fileId = Number(src.slice('attachment:'.length))

  await page.reload()
  const again = page.getByRole('main').getByRole('region', { name: '항목 상세' })
  const shown = again.getByRole('textbox', { name: '요구 내용' })
  await expect(shown.getByRole('heading', { level: 2, name: '증거금 한도' })).toBeVisible()
  await expect(shown.getByRole('listitem')).toHaveText(`1회 ${word} 1억 원`)
  const img = shown.locator('img')
  await expect(img).toHaveAttribute('src', `/api/attachments/${fileId}`)
  await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(40)

  await again.getByRole('tab', { name: '첨부' }).click()
  await expect(again.getByText(/^스크린샷 \d{4}-\d{2}-\d{2} \d{6}\.png$/)).toBeVisible()

  await page.goto('/lists/BIZ_REQ')
  await expect(page.locator('section.listpage[data-live="true"]')).toBeVisible()
  const grid = page.getByRole('grid', { name: '현업 요구사항' })
  const row = await grid.locator('[role=gridcell][data-col="name"]', { hasText: name }).first().getAttribute('data-r')
  const cell = grid.locator(`[role=gridcell][data-r="${row}"][data-col="fields.content"]`).first()
  await expect(cell).toHaveText(`증거금 한도\n1회 ${word} 1억 원`, { useInnerText: false })
  await expect(cell).toHaveCSS('white-space', 'nowrap')
  await context.close()
})

test('a VIEWER reads the body rendered: no toolbar, nothing to type into; the list page never loads the editor', async ({ page }) => {
  const editorFiles: string[] = []
  page.on('request', (r) => {
    if (/\/assets\/RichEditor-/.test(r.url())) editorFiles.push(r.url())
  })
  await loginAs(page, 'viewer1')
  await page.goto('/lists/BIZ_REQ')
  await expect(page.locator('section.listpage[data-live="true"]')).toBeVisible()
  await expect(page.getByRole('grid', { name: '현업 요구사항' }).locator('[role=gridcell][data-col="name"]').first()).toBeVisible()
  expect(editorFiles).toEqual([])

  const panel = await openItem(page)
  const body = panel.getByRole('textbox', { name: '요구 내용' })
  await expect(body.getByRole('heading', { level: 2, name: '증거금 한도' })).toBeVisible()
  await expect(body.getByRole('listitem')).toHaveText(`1회 ${word} 1억 원`)
  await expect(panel.getByRole('toolbar', { name: '서식' })).toHaveCount(0)
  await expect(body).toHaveAttribute('contenteditable', 'false')
  expect(editorFiles.length).toBeGreaterThan(0)
})

test('search finds a word written in the body', async ({ page }) => {
  await loginAs(page, 'biz1')
  await page.goto('/')
  const box = page.getByRole('combobox', { name: '검색' })
  await page.keyboard.press('ControlOrMeta+k')
  await box.fill(word)
  const hit = page.getByRole('listbox', { name: '검색 결과' }).getByRole('option', { name: new RegExp(word) })
  await expect(hit).toBeVisible()
  await box.press('Enter')
  await expect(page).toHaveURL(new RegExp(`/items/${id}$`))
})
