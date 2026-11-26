import { expect, test } from '@playwright/test'
import { apiAs, loginAs, type ApiClient } from './support'

let ba1: ApiClient
let projectId: number
let mgId: number
/** A 현행 시스템 made for this run, so the 추적표 filtered by it shows this run's requirement alone. */
let systemId: number
const t = Date.now()

test.beforeAll(async () => {
  const admin = await apiAs('admin')
  ba1 = await apiAs('ba1')
  projectId = ((await ba1.get('/api/projects')) as { id: number }[])[0].id
  mgId = ((await ba1.get(`/api/projects/${projectId}/biz`)) as { id: number; code: string }[]).find((b) => b.code === 'MG')!.id
  systemId = ((await admin.post(`/api/admin/projects/${projectId}/systems`, { name: `추천 시스템 ${t}` })) as { id: number }).id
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

test('연결 추가 suggests the 화면 named like the BA 요구사항, one click links it, and the 추적표 shows the link', async ({ page }, info) => {
  const name = `외화 송금 한도 조회 ${t}`
  const ba = await create('BA_REQ', { name, system: systemId, 'fields.content': '고객별 외화 송금 한도와 남은 한도를 조회할 수 있어야 한다.' })
  const screen = await create('SCREEN', { name, 'fields.content': '외화 송금 한도를 고객별로 조회하는 화면이다.' })
  // Unlike in name and in no link of the requirement: not suggested. (A run's timestamp in its name would make it alike.)
  const unlike = await create('SCREEN', { name: '휴면 계좌 해지' })

  await page.setViewportSize({ width: 1440, height: 900 })
  await loginAs(page, 'ba1')
  await page.goto(`/items/${ba.id}`)
  const detail = page.getByRole('region', { name: '항목 상세' })
  await detail.getByRole('tab', { name: '연결' }).click()
  await detail.getByLabel('연결 종류').selectOption({ label: '반영 항목 (화면)' })

  const suggested = detail.getByRole('list', { name: '추천 항목' }).getByRole('listitem').filter({ hasText: screen.code })
  await expect(suggested).toContainText(name)
  await expect(suggested).toContainText('화면')
  await expect(suggested).toContainText('이름이 비슷함')
  await expect(suggested).toContainText('같은 업무')
  await expect(detail.getByRole('list', { name: '추천 항목' })).not.toContainText(unlike.code)
  await expect(detail.getByLabel('연결할 항목')).toBeVisible()
  await page.screenshot({ path: info.outputPath('link-suggest-1440.png') })
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.screenshot({ path: info.outputPath('link-suggest-1280.png') })

  await detail.getByRole('button', { name: `${screen.code} 연결`, exact: true }).click()
  await expect(detail.getByRole('list', { name: '이 항목의 연결' })).toContainText(screen.code)
  await expect(detail.getByRole('button', { name: `${screen.code} 연결`, exact: true })).toHaveCount(0)

  await page.goto(`/trace-matrix?system=${systemId}`)
  const matrix = page.getByRole('table', { name: '요구사항추적표' })
  const row = matrix.locator('tbody tr:not(.spacer)').filter({ hasText: ba.code })
  await expect(row).toHaveCount(1)
  // The 추적표's 화면 column (trace-matrix.spec.ts COLUMN.screen).
  await expect(row.locator('td').nth(8)).toHaveText(new RegExp(screen.code))
})
