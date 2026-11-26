import { expect, test } from '@playwright/test'
import { apiAs, loginAs, type ApiClient } from './support'

test.describe.configure({ mode: 'serial' })

let ba1: ApiClient
let flaggedName: string
let commentedName: string

const batch = (projectId: number, b: unknown) =>
  ba1.post(`/api/projects/${projectId}/batch`, b) as Promise<{ createdIds: number[]; rejected: unknown[] }>

// The 프로그램 list runs past 100 rows; its last two rows carry the badges: one an 영향확인 "!" and an open comment, the
// one above it twelve open comments.
test.beforeAll(async () => {
  ba1 = await apiAs('ba1')
  const projectId = ((await ba1.get('/api/projects')) as { id: number }[])[0].id
  const mg = ((await ba1.get(`/api/projects/${projectId}/biz`)) as { id: number; code: string }[]).find((b) => b.code === 'MG')!.id
  const programs = async () => ((await ba1.get(`/api/projects/${projectId}/items?type=PROGRAM`)) as { items: { id: number }[] }).items
  const t = Date.now()
  const short = 100 - (await programs()).length
  if (short > 0) {
    const filled = await batch(projectId, {
      creates: Array.from({ length: short }, (_, i) => ({ type: 'PROGRAM', values: { biz: mg, code: `RN${t}-${i}`, name: `행 번호 ${t} ${i}` } })),
    })
    expect(filled.rejected).toEqual([])
  }
  flaggedName = `영향과 댓글 ${t}`
  commentedName = `댓글 열둘 ${t}`
  const made = await batch(projectId, { creates: [
    { type: 'TABLE', values: { biz: mg, code: `RT${t}`, name: `행 번호 테이블 ${t}`, origin: 'NEW' } },
    { type: 'PROGRAM', values: { biz: mg, code: `RC${t}`, name: commentedName } },
    { type: 'PROGRAM', values: { biz: mg, code: `RF${t}`, name: flaggedName } },
  ] })
  expect(made.rejected).toEqual([])
  const [table, commented, flagged] = made.createdIds
  const last = (await programs()).filter((p) => p.id !== commented && p.id !== flagged).at(-1)!.id
  await batch(projectId, { moves: [{ itemId: commented, afterId: last }] })
  await batch(projectId, { moves: [{ itemId: flagged, afterId: commented }] })
  await ba1.post('/api/links', { type: 'USES', fromId: flagged, toId: table, attrs: { crud: 'R' } })
  await batch(projectId, { edits: [{ itemId: table, field: 'name', value: `바뀐 테이블 ${t}` }] })
  await expect.poll(async () => ((await ba1.get(`/api/items/${flagged}/impact-count`)) as { count: number }).count).toBeGreaterThan(0)
  await ba1.post(`/api/items/${flagged}/comments`, { field: 'name', body: '행 번호 옆 댓글' })
  for (let i = 0; i < 12; i++) await ba1.post(`/api/items/${commented}/comments`, { field: 'name', body: `댓글 ${i}` })
})

for (const width of [1280, 1440]) {
  test(`at ${width} px a row number of three digits or more shows whole beside its "!" and comment count`, async ({ browser }) => {
    const page = await (await browser.newContext({ viewport: { width, height: 900 } })).newPage()
    await loginAs(page, 'ba1')
    await page.goto('/lists/PROGRAM')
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

    for (const rh of [flagged, commented]) {
      const seen = await rh.evaluate((el) => {
        const box = el.getBoundingClientRect()
        const open = el.querySelector('.grnopen')!.getBoundingClientRect()
        return {
          number: el.lastChild!.textContent, row: Number((el as HTMLElement).dataset.rh) + 1, whole: el.scrollWidth <= el.clientWidth,
          openInside: open.left >= box.left && open.right <= box.right,
        }
      })
      expect(seen.row).toBeGreaterThanOrEqual(100)
      expect(seen).toEqual({ number: String(seen.row), row: seen.row, whole: true, openInside: true })
    }
    await page.context().close()
  })
}
