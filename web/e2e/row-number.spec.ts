import { expect, test } from '@playwright/test'
import { apiAs, loginAs, type ApiClient } from './support'

test.describe.configure({ mode: 'serial' })

let admin: ApiClient
let address: string
let flaggedName: string
let commentedName: string

// An 업무 of this run holds 102 프로그램; its last two rows carry the badges: one an 영향확인 "!" and an open comment, the
// one above it twelve open comments. The list shows that 업무 alone, so their row numbers are 101 and 102.
test.beforeAll(async () => {
  admin = await apiAs('admin')
  const projectId = ((await admin.get('/api/projects')) as { id: number }[])[0].id
  const t = Date.now()
  const biz = ((await admin.post(`/api/admin/projects/${projectId}/biz`, { code: `RN${t}`, name: `행 번호 ${t}` })) as { id: number }).id
  address = `/lists/PROGRAM?biz=${biz}`
  flaggedName = `영향과 댓글 ${t}`
  commentedName = `댓글 열둘 ${t}`
  const made = (await admin.post(`/api/projects/${projectId}/batch`, { creates: [
    ...Array.from({ length: 100 }, (_, i) => ({ type: 'PROGRAM', values: { biz, code: `RN${t}-${i}`, name: `행 번호 ${t} ${i}` } })),
    { type: 'PROGRAM', values: { biz, code: `RC${t}`, name: commentedName } },
    { type: 'PROGRAM', values: { biz, code: `RF${t}`, name: flaggedName } },
    { type: 'TABLE', values: { biz, code: `RT${t}`, name: `행 번호 테이블 ${t}`, origin: 'NEW' } },
  ] })) as { createdIds: number[]; rejected: unknown[] }
  expect(made.rejected).toEqual([])
  const [commented, flagged, table] = made.createdIds.slice(100)
  await admin.post(`/api/projects/${projectId}/batch`, { moves: [{ itemId: commented, afterId: made.createdIds[99] }] })
  await admin.post(`/api/projects/${projectId}/batch`, { moves: [{ itemId: flagged, afterId: commented }] })
  await admin.post('/api/links', { type: 'USES', fromId: flagged, toId: table, attrs: { crud: 'R' } })
  await admin.post(`/api/projects/${projectId}/batch`, { edits: [{ itemId: table, field: 'name', value: `바뀐 테이블 ${t}` }] })
  await expect.poll(async () => ((await admin.get(`/api/items/${flagged}/impact-count`)) as { count: number }).count).toBeGreaterThan(0)
  await admin.post(`/api/items/${flagged}/comments`, { field: 'name', body: '행 번호 옆 댓글' })
  for (let i = 0; i < 12; i++) await admin.post(`/api/items/${commented}/comments`, { field: 'name', body: `댓글 ${i}` })
})

for (const width of [1280, 1440]) {
  test(`at ${width} px a three-digit row number shows whole beside its "!" and comment count`, async ({ browser }) => {
    const page = await (await browser.newContext({ viewport: { width, height: 900 } })).newPage()
    await loginAs(page, 'admin')
    await page.goto(address)
    await expect(page.locator('section.listpage[data-live="true"]')).toBeVisible()
    const grid = page.getByRole('grid', { name: '프로그램' })
    await grid.evaluate((el) => { el.scrollTop = el.scrollHeight })

    const rowOf = async (name: string) => {
      const cell = grid.locator('[role=gridcell][data-col="name"]', { hasText: name })
      await expect(cell).toBeVisible()
      return grid.locator(`[role=rowheader][data-rh="${await cell.getAttribute('data-r')}"]`)
    }
    const flagged = await rowOf(flaggedName)
    const commented = await rowOf(commentedName)
    await expect(flagged.locator('.grnimp')).toHaveText('!')
    await expect(flagged.locator('.grncmt')).toHaveText('1')
    await expect(commented.locator('.grncmt')).toHaveText('12')
    await flagged.hover()
    await expect(flagged.getByRole('button', { name: '상세 열기' })).toBeVisible()

    for (const [rh, row] of [[flagged, 102], [commented, 101]] as const) {
      const seen = await rh.evaluate((el) => {
        const box = el.getBoundingClientRect()
        const open = el.querySelector('.grnopen')!.getBoundingClientRect()
        return {
          number: el.lastChild!.textContent, whole: el.scrollWidth <= el.clientWidth,
          openInside: open.left >= box.left && open.right <= box.right,
        }
      })
      expect(seen).toEqual({ number: String(row), whole: true, openInside: true })
    }
    await page.context().close()
  })
}
