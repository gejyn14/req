import { expect, test, type Browser, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { inflateRawSync } from 'node:zlib'
import { apiAs, loginAs, type ApiClient } from './support'

test.describe.configure({ mode: 'serial' })

let ba1: ApiClient
let projectId: number
let projectName: string
let mgId: number
const t = Date.now()

test.beforeAll(async () => {
  ba1 = await apiAs('ba1')
  const project = ((await ba1.get('/api/projects')) as { id: number; name: string }[])[0]
  projectId = project.id
  projectName = project.name
  mgId = ((await ba1.get(`/api/projects/${projectId}/biz`)) as { id: number; code: string }[]).find((b) => b.code === 'MG')!.id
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

/** A drawn stand-in for a screen capture: a title bar, an input with its label, and a button. */
async function capture(page: Page): Promise<Buffer> {
  const b64 = await page.evaluate(() => {
    const c = document.createElement('canvas')
    c.width = 480
    c.height = 160
    const g = c.getContext('2d')!
    g.fillStyle = '#f4f6f8'
    g.fillRect(0, 0, 480, 160)
    g.fillStyle = '#1d5c8a'
    g.fillRect(0, 0, 480, 36)
    g.fillStyle = '#ffffff'
    g.font = '16px sans-serif'
    g.fillText('주문 등록', 14, 24)
    g.fillStyle = '#333333'
    g.font = '13px sans-serif'
    g.fillText('주문번호', 20, 76)
    g.strokeStyle = '#8a94a6'
    g.strokeRect(96, 60, 220, 24)
    g.fillStyle = '#1d5c8a'
    g.fillRect(364, 112, 96, 30)
    g.fillStyle = '#ffffff'
    g.fillText('저장', 398, 132)
    return c.toDataURL('image/png').split(',')[1]
  })
  return Buffer.from(b64, 'base64')
}

/** The files of a zip by name, from its central directory, stored or deflated. */
function unzip(zip: Buffer): Map<string, Buffer> {
  let end = zip.length - 22
  while (end >= 0 && zip.readUInt32LE(end) !== 0x06054b50) end--
  const out = new Map<string, Buffer>()
  let at = zip.readUInt32LE(end + 16)
  for (let n = zip.readUInt16LE(end + 10); n > 0; n--) {
    const method = zip.readUInt16LE(at + 10)
    const packed = zip.readUInt32LE(at + 20)
    const nameLen = zip.readUInt16LE(at + 28)
    const local = zip.readUInt32LE(at + 42)
    const name = zip.subarray(at + 46, at + 46 + nameLen).toString('utf8')
    at += 46 + nameLen + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32)
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28)
    const raw = zip.subarray(start, start + packed)
    out.set(name, method === 8 ? inflateRawSync(raw) : raw)
  }
  return out
}

const doc = (page: Page) => page.getByRole('textbox', { name: '문서' })

test('ba1 exports a 화면설계서 as a zip and imports it into another 화면: the same text, picture and chips, the IO 항목 as a table; ba2 sees it arrive; 문서 내보내기 takes the list\'s documents', async ({ browser }, info) => {
  const from = await create('SCREEN', { name: `주문 등록 화면 ${t}`, biz: mgId })
  await create('SCREEN_IO', { code: 'ORD_NO', name: '주문번호', 'fields.io': '출력', 'fields.data_type': 'CHAR(12)' }, from.id)
  const req = await create('BA_REQ', { name: `주문 등록 요구 ${t}`, biz: mgId })
  const into = await create('SCREEN', { name: `주문 변경 화면 ${t}`, biz: mgId })

  // ba1 writes the 화면설계서: a heading, a capture, the IO view, # an item and @ a person
  const a = await person(browser, 'ba1')
  await a.goto(`/items/${from.id}`)
  await a.getByRole('tab', { name: '문서' }).click()
  await expect(a.locator('.docstatus')).toHaveText('저장됨')
  await doc(a).click()
  await a.getByRole('button', { name: '제목 2' }).click()
  await a.keyboard.type('주문 등록')
  await a.keyboard.press('Enter')
  await a.keyboard.type('고객이 주문을 등록합니다.')
  await a.keyboard.press('Enter')
  await a.locator('.rttools input[type=file]').setInputFiles({ name: '주문등록.png', mimeType: 'image/png', buffer: await capture(a) })
  await expect(doc(a).locator('img')).toBeVisible()
  await a.getByRole('button', { name: 'IO 항목 넣기' }).click()
  await expect(doc(a).getByRole('table', { name: '화면 IO 항목' })).toContainText('ORD_NO주문번호')
  await doc(a).locator('p', { hasText: '고객이' }).click()
  await a.keyboard.press('End')
  await a.keyboard.type(` 근거 #${req.code}`)
  await expect(a.getByRole('listbox', { name: '항목 선택' }).getByRole('option').first()).toContainText(req.code)
  await a.keyboard.press('Enter')
  await a.keyboard.type('확인 @박개') // the # picker left a space after the chip
  await expect(a.getByRole('listbox', { name: '사용자 선택' }).getByRole('option').first()).toContainText('박개발')
  await a.keyboard.press('Enter')
  await expect(doc(a).getByText('@박개발')).toBeVisible()

  // 내보내기: <코드> <이름>.zip holding the markdown and the capture it links
  const saving = a.waitForEvent('download')
  await a.getByRole('button', { name: '내보내기', exact: true }).click()
  const saved = await saving
  expect(saved.suggestedFilename()).toBe(`${from.code} 주문 등록 화면 ${t}.zip`)
  const zipPath = (await saved.path())!
  const files = unzip(readFileSync(zipPath))
  const md = files.get(`${from.code} 주문 등록 화면 ${t}.md`)!.toString('utf8')
  expect(md).toContain('## 주문 등록\n\n')
  expect(md).toContain(`[#${req.code} 주문 등록 요구 ${t}](http://127.0.0.1:`)
  expect(md).toContain(`/items/${req.id}) 확인 @박개발`)
  expect(md).toMatch(/!\[주문등록\.png\]\(images\/\d+\.png\)/)
  expect(md).toMatch(/\| ORD_NO \| 주문번호 \|/)
  const picture = md.match(/images\/\d+\.png/)![0]
  expect(files.get(picture)!.subarray(1, 4).toString()).toBe('PNG')

  // ba1 and ba2 open the other 화면's document, where ba1 has already written a line
  await a.goto(`/items/${into.id}`)
  await a.getByRole('tab', { name: '문서' }).click()
  await expect(a.locator('.docstatus')).toHaveText('저장됨')
  await doc(a).click()
  await a.keyboard.type('초안입니다.')
  const b = await person(browser, 'ba2')
  await b.goto(`/items/${into.id}?tab=document`)
  await expect(doc(b)).toContainText('초안입니다.')

  // 가져오기 with text there asks where it goes; 바꾸기 puts the zip's document in its place
  const choosing = a.waitForEvent('filechooser')
  await a.getByRole('button', { name: '가져오기' }).click()
  await (await choosing).setFiles({ name: saved.suggestedFilename(), mimeType: 'application/zip', buffer: readFileSync(zipPath) })
  const ask = a.getByRole('dialog', { name: '가져오기' })
  await expect(ask).toContainText('문서에 이미 내용이 있습니다. 가져온 내용을 어디에 넣을까요?')
  await a.screenshot({ path: info.outputPath('markdown-import-dialog-1440.png') })
  await ask.getByRole('button', { name: '바꾸기' }).click()
  await expect(ask).toHaveCount(0)

  for (const page of [a, b]) {
    await expect(doc(page).getByRole('heading', { level: 2, name: '주문 등록' })).toBeVisible()
    await expect(doc(page)).not.toContainText('초안입니다.')
    await expect(doc(page).locator(`a.mchip[href="/items/${req.id}"]`)).toContainText(`${req.code} 주문 등록 요구 ${t}`)
    await expect(doc(page).getByText('@박개발')).toBeVisible()
    await expect(doc(page).getByRole('table')).toContainText('ORD_NO주문번호')
    const pic = doc(page).getByRole('img', { name: '주문등록.png' })
    await expect(pic).toBeVisible()
    await expect.poll(() => pic.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(480)
  }
  // the capture came in as a file of this 화면, not a link back to the other one's
  const own = (await ba1.get(`/api/items/${into.id}/attachments`)) as { id: number }[]
  expect(own).toHaveLength(1)
  expect(await doc(a).getByRole('img', { name: '주문등록.png' }).getAttribute('src')).toBe(`/api/attachments/${own[0].id}`)
  await doc(a).getByRole('heading', { level: 2, name: '주문 등록' }).click()
  await a.screenshot({ path: info.outputPath('markdown-reimported-1440.png') })
  await b.context().close()

  // 문서 내보내기 on the list: the shown rows' documents in one zip the server writes, once the readable copy has come in
  await expect.poll(async () => {
    const zip = (await ba1.post(`/api/projects/${projectId}/documents/export`, { type: 'SCREEN', itemIds: [into.id] })) as Buffer
    return unzip(zip).get(`${into.code} 주문 변경 화면 ${t}.md`)?.toString('utf8') ?? ''
  }, { timeout: 20_000 }).toContain('@박개발')
  await a.goto(`/lists/SCREEN?biz=${mgId}`)
  await expect(a.locator('section.listpage[data-live="true"]')).toBeVisible()
  const listing = a.waitForEvent('download')
  await a.getByRole('button', { name: '문서 내보내기' }).click()
  const all = await listing
  expect(all.suggestedFilename()).toMatch(new RegExp(`^${projectName}_화면_문서_\\d{8}\\.zip$`))
  const inAll = unzip(readFileSync((await all.path())!))
  expect(inAll.get(`${into.code} 주문 변경 화면 ${t}.md`)?.toString('utf8')).toContain(`/items/${req.id}) 확인 @박개발`)
  expect([...inAll.keys()].filter((n) => n.startsWith('images/'))).toContain(`images/${own[0].id}.png`)
  await a.context().close()
})
