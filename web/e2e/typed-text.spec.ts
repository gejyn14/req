import { expect, test, type Page } from '@playwright/test'
import { apiAs, loginAs, type ApiClient } from './support'

/**
 * L1 item 1 (W1 개발자 v2 finding 2): what is typed in a plain text box of 정보 is kept however the person leaves. A
 * 개발자 writes three 단위테스트 from a 프로그램's 명세 and presses the browser's Back right after typing each 예상 결과;
 * a reload right after typing keeps the text too. With SHOTS_DIR set, the screens are kept there at 1440 px.
 */
test.describe.configure({ mode: 'serial' })
test.use({ viewport: { width: 1440, height: 900 } })

const t = Date.now()
let admin: ApiClient
let ba1: ApiClient
let dev1: ApiClient
let projectId: number
let bizId: number
let programId: number
const kept = new Map<number, number[]>()

const shot = (page: Page, name: string) =>
  page.screenshot({ path: process.env.SHOTS_DIR ? `${process.env.SHOTS_DIR}/${name}.png` : test.info().outputPath(`${name}.png`) })

interface Item { id: number; code: string; name: string | null; fields: Record<string, unknown> }

async function assign(client: ApiClient): Promise<void> {
  const me = ((await client.get('/api/auth/me')) as { id: number }).id
  const before = ((await admin.get(`/api/admin/projects/${projectId}/user-biz`)) as Record<string, number[]>)[String(me)] ?? []
  kept.set(me, before)
  await admin.put(`/api/admin/users/${me}/biz`, { bizIds: [...before, bizId] })
}

test.beforeAll(async () => {
  admin = await apiAs('admin')
  ba1 = await apiAs('ba1')
  dev1 = await apiAs('dev1')
  projectId = ((await ba1.get('/api/projects')) as { id: number }[])[0].id
  bizId = ((await admin.post(`/api/admin/projects/${projectId}/biz`, { code: `L${t}`, name: `남는 글 ${t}` })) as { id: number }).id
  await assign(ba1)
  await assign(dev1)
  const r = (await ba1.post(`/api/projects/${projectId}/batch`, {
    creates: [{ type: 'PROGRAM', values: { biz: bizId, code: `LP${t}`, name: '증거금 계산' } }],
  })) as { createdIds: number[]; rejected: unknown[] }
  expect(r.rejected).toEqual([])
  programId = r.createdIds[0]
})

test.afterAll(async () => {
  for (const [id, bizIds] of kept) await admin.put(`/api/admin/users/${id}/biz`, { bizIds })
})

const expected = (n: number) => `증거금 ${n}000원이 남는다 ${t}`

test('a 개발자 writes three 단위테스트 from the 명세, pressing Back right after each 예상 결과, and all three keep it', async ({ page }) => {
  await loginAs(page, 'dev1')
  const made: number[] = []
  for (const n of [1, 2, 3]) {
    await page.goto(`/items/${programId}/spec`)
    await page.getByRole('button', { name: '새 단위테스트' }).click()
    await expect(page).toHaveURL(/\/items\/\d+$/)
    made.push(Number(new URL(page.url()).pathname.split('/').pop()))
    const box = page.getByRole('region', { name: '항목 상세' }).getByLabel('예상 결과', { exact: true })
    await box.click()
    await page.keyboard.type(expected(n))
    if (n === 3) await shot(page, 'l1-typed-before-back')
    await page.goBack()
    await expect(page).toHaveURL(new RegExp(`/items/${programId}/spec$`))
  }
  for (const [i, id] of made.entries()) {
    await expect.poll(async () => ((await dev1.get(`/api/items/${id}`)) as Item).fields.expected).toBe(expected(i + 1))
  }
  // coming back to one, the text is in its box
  await page.goto(`/items/${made[0]}`)
  const box = page.getByRole('region', { name: '항목 상세' }).getByLabel('예상 결과', { exact: true })
  await expect(box).toHaveValue(expected(1))
})

test('a reload right after typing keeps the text, and 저장됨 shows by the label once it is stored', async ({ page }) => {
  const r = (await dev1.post(`/api/projects/${projectId}/batch`, {
    creates: [{ type: 'UNIT_TEST', values: { biz: bizId, name: `새로고침 ${t}` } }],
  })) as { createdIds: number[] }
  const id = r.createdIds[0]
  await loginAs(page, 'dev1')
  await page.goto(`/items/${id}`)
  const panel = page.getByRole('region', { name: '항목 상세' })
  await panel.getByLabel('예상 결과', { exact: true }).click()
  await page.keyboard.type(expected(4))
  await page.reload()
  await expect(page.getByRole('region', { name: '항목 상세' }).getByLabel('예상 결과', { exact: true })).toHaveValue(expected(4))
  expect(((await dev1.get(`/api/items/${id}`)) as Item).fields.expected).toBe(expected(4))

  const again = page.getByRole('region', { name: '항목 상세' })
  await again.getByLabel('테스트 내용', { exact: true }).click()
  await page.keyboard.type('증거금을 계산한다')
  const field = again.locator('.ifield').filter({ has: page.getByLabel('테스트 내용', { exact: true }) })
  await expect(field.getByRole('status')).toHaveText('저장됨')
  await shot(page, 'l1-saved-1440')
})
