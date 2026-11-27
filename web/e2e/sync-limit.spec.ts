import { expect, test, type Locator, type Page } from '@playwright/test'
import { apiAs, loginAs, type ApiClient } from './support'

test.describe.configure({ mode: 'serial' })

const TOO_LARGE = '한 번에 보내기에는 내용이 너무 큽니다. 나눠서 붙여 넣으세요.'

let ba1: ApiClient
let projectId: number

test.beforeAll(async () => {
  ba1 = await apiAs('ba1')
  projectId = ((await ba1.get('/api/projects')) as { id: number }[])[0].id
})

/** A new 화면 of ba1's, moved to the top of the list. */
async function topScreen(name: string): Promise<number> {
  const r = (await ba1.post(`/api/projects/${projectId}/batch`, { creates: [{ type: 'SCREEN', values: { name } }] })) as {
    createdIds: number[]
  }
  const id = r.createdIds[0]
  await ba1.post(`/api/projects/${projectId}/batch`, { moves: [{ itemId: id, afterId: null }] })
  return id
}

const nameOf = async (id: number) => ((await ba1.get(`/api/items/${id}`)) as { name: string }).name

async function openScreens(page: Page): Promise<void> {
  await page.goto('/lists/SCREEN')
  await expect(page.locator('section.listpage[data-live="true"]')).toBeVisible()
}

async function cell(page: Page, row: number, label: string): Promise<Locator> {
  const key = await page.getByRole('columnheader', { name: label, exact: true }).getAttribute('data-col')
  return page.locator(`[role=gridcell][data-r="${row}"][data-col="${key}"]`)
}

const sink = (page: Page) => page.getByRole('textbox', { name: '셀 입력' })

test('a paste too big for one message is refused before it is sent: the notice, the cell as it was, the socket left open', async ({ page }) => {
  const name = `큰 붙여넣기 ${Date.now()}`
  const id = await topScreen(name)
  const sent: number[] = []
  let sockets = 0
  page.on('websocket', (ws) => {
    sockets++
    ws.on('framesent', (f) => sent.push(String(f.payload).length))
  })
  await loginAs(page, 'ba1')
  await openScreens(page)
  const opened = sockets
  const target = await cell(page, 0, '화면명')
  await expect(target).toHaveText(name)
  await target.click()
  // 2.7 million Hangul: under the server's 8MB in characters, 8.1MB as the UTF-8 the socket sends.
  await sink(page).evaluate((el) => {
    const data = new DataTransfer()
    data.setData('text/plain', '가'.repeat(2_700_000))
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  })
  await expect(page.getByRole('status').filter({ hasText: TOO_LARGE })).toBeVisible()
  await expect(target).toHaveText(name)
  expect(Math.max(0, ...sent)).toBeLessThan(10_000)
  expect(await nameOf(id)).toBe(name)
  await expect(page.locator('section.listpage[data-live="true"]')).toBeVisible()
  expect(sockets).toBe(opened)
})

test('a batch the server closes the socket over (1009) fails once, is not sent again, and the next edit goes through', async ({ page }) => {
  const tag = Date.now()
  const id = await topScreen(`넘침 ${tag}`)
  const MARK = `__too_big_${tag}__`
  const closes: (number | undefined)[] = []
  let marked = 0
  let connections = 0
  // The real server behind the page's socket; a batch carrying MARK goes to it padded past the server's 8MB, as a
  // client with a bigger budget than the server's limit would send it.
  await page.routeWebSocket(/\/ws$/, (ws) => {
    connections++
    const server = ws.connectToServer()
    ws.onMessage((m) => {
      const text = String(m)
      if (!text.includes(MARK)) return server.send(text)
      marked++
      server.send(`${text.slice(0, -1)},"pad":"${'x'.repeat(8_400_000)}"}`)
    })
    server.onClose((code, reason) => {
      closes.push(code)
      void ws.close({ code, reason })
    })
  })
  await loginAs(page, 'ba1')
  await openScreens(page)
  const opened = connections
  const before = closes.length // the login page's socket
  const name = await cell(page, 0, '화면명')
  await expect(name).toHaveText(`넘침 ${tag}`)
  await name.click()
  await page.keyboard.type(MARK)
  await page.keyboard.press('Enter')

  await expect(page.getByRole('status').filter({ hasText: TOO_LARGE })).toBeVisible()
  expect(closes.slice(before)).toEqual([1009])
  await expect(name).toHaveText(`넘침 ${tag}`)
  await expect(page.locator('section.listpage[data-live="true"]')).toBeVisible()

  await name.click()
  await page.keyboard.type(`고침 ${tag}`)
  await page.keyboard.press('Enter')
  await expect.poll(() => nameOf(id)).toBe(`고침 ${tag}`)
  await page.waitForTimeout(3_000)
  expect(marked).toBe(1)
  expect(connections).toBe(opened + 1) // one reconnect, no loop
  expect(closes.slice(before)).toEqual([1009])
})
