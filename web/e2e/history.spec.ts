import { expect, test, type Locator, type Page } from '@playwright/test'
import { apiAs, loginAs, type ApiClient } from './support'

test.describe.configure({ mode: 'serial' })

let ba1: ApiClient
let admin: ApiClient
let projectId: number

test.beforeAll(async () => {
  ba1 = await apiAs('ba1')
  admin = await apiAs('admin')
  projectId = ((await ba1.get('/api/projects')) as { id: number }[])[0].id
})

const batch = (b: unknown) => ba1.post(`/api/projects/${projectId}/batch`, b) as Promise<{ createdIds: (number | null)[]; rejected: unknown[] }>
const rename = (id: number, name: string, as = ba1) =>
  as.post(`/api/projects/${projectId}/batch`, { edits: [{ itemId: id, field: 'name', value: name }] })

async function openScreens(page: Page): Promise<Locator> {
  await page.goto('/lists/SCREEN')
  await expect(page.locator('section.listpage[data-live="true"]')).toBeVisible()
  const grid = page.getByRole('grid', { name: '화면' })
  await expect(grid).toBeVisible()
  return grid
}

async function cell(page: Page, row: number, label: string): Promise<Locator> {
  const key = await page.getByRole('columnheader', { name: label, exact: true }).getAttribute('data-col')
  return page.locator(`[role=gridcell][data-r="${row}"][data-col="${key}"]`)
}

/** `yyyy-MM-ddTHH:mm` in Asia/Seoul, as a datetime-local input takes it. */
function seoulLocal(at: Date): string {
  const p = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(at)
  const v = (t: string) => p.find((x) => x.type === t)!.value
  return `${v('year')}-${v('month')}-${v('day')}T${v('hour')}:${v('minute')}`
}

test('이력: the name changed twice, 되돌리기 on the first change brings the first name back as a new history row', async ({ page }) => {
  const t = Date.now()
  const r = await batch({ creates: [{ type: 'SCREEN', values: { name: `처음 ${t}` } }] })
  const id = r.createdIds[0]!
  await batch({ moves: [{ itemId: id, afterId: null }] })
  await rename(id, `둘째 ${t}`)
  // by another person: one person's edits of one field within 10 minutes are one history row
  await rename(id, `셋째 ${t}`, admin)

  await loginAs(page, 'ba1')
  await openScreens(page)
  await (await cell(page, 0, '화면명')).click()
  await page.keyboard.press('ControlOrMeta+Enter')
  const drawer = page.getByRole('region', { name: '항목 상세' })
  await drawer.getByRole('tab', { name: '이력' }).click()
  const history = drawer.getByRole('table', { name: '변경 이력' })
  const rows = history.locator('tbody tr')
  await expect(rows.first()).toContainText(`셋째 ${t}`)
  const first = rows.filter({ hasText: `처음 ${t}` }).filter({ hasText: `둘째 ${t}` })
  await expect(first).toHaveCount(1)
  const before = await rows.count()

  await first.getByRole('button', { name: '되돌리기' }).click()
  await expect(drawer.locator('.dname')).toHaveText(`처음 ${t}`)
  await expect(rows).toHaveCount(before + 1)
  await expect(rows.first()).toContainText(`셋째 ${t}`)
  await expect(rows.first()).toContainText(`처음 ${t}`)
  await expect.poll(async () => ((await ba1.get(`/api/items/${id}`)) as { name: string }).name).toBe(`처음 ${t}`)

  // 이 시점 보기: read-only, as the item stood then (a minute from now: as it is now).
  await drawer.getByLabel('시점').fill(seoulLocal(new Date(Date.now() + 60_000)))
  await drawer.getByRole('button', { name: '이 시점 보기' }).click()
  const asOf = drawer.getByRole('region', { name: '이 시점의 값' })
  await expect(asOf).toContainText(`처음 ${t}`)
  await expect(asOf.locator('input, textarea, select')).toHaveCount(0)
})
