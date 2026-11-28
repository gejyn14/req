import { expect, test, type Page } from '@playwright/test'
import { apiAs, loginAs, type ApiClient } from './support'

/**
 * The user's ruling of 2026-11-28: once 설계 is confirmed, a link change raises 영향확인. ba1 links a requirement to a
 * 신규 테이블 that a 설계 확정 기준선 of this spec's own 업무 keeps; dev1, who owns the 테이블 and the 프로그램 that uses
 * it, gets one 영향확인 in the bell naming the link and the requirement. Before that 기준선 the same link is only a 연결
 * note. With SHOTS_DIR set, the bell is kept there at 1440 px.
 */
test.describe.configure({ mode: 'serial' })
test.use({ viewport: { width: 1440, height: 900 } })

const t = Date.now()
let admin: ApiClient
let ba1: ApiClient
let dev1: ApiClient
let projectId: number
let bizId: number
let ba1Id: number
let ba1Biz: number[]
let baselineId: number | null = null

const shot = (page: Page, name: string) =>
  page.screenshot({ path: process.env.SHOTS_DIR ? `${process.env.SHOTS_DIR}/${name}.png` : test.info().outputPath(`${name}.png`) })

test.beforeAll(async () => {
  admin = await apiAs('admin')
  ba1 = await apiAs('ba1')
  dev1 = await apiAs('dev1')
  projectId = ((await ba1.get('/api/projects')) as { id: number }[])[0].id
  bizId = ((await admin.post(`/api/admin/projects/${projectId}/biz`, { code: `DL${t}`, name: `설계 확정 ${t}` })) as { id: number }).id
  ba1Id = ((await ba1.get('/api/auth/me')) as { id: number }).id
  ba1Biz = ((await admin.get(`/api/admin/projects/${projectId}/user-biz`)) as Record<string, number[]>)[String(ba1Id)] ?? []
  await admin.put(`/api/admin/users/${ba1Id}/biz`, { bizIds: [...ba1Biz, bizId] })
})

test.afterAll(async () => {
  if (baselineId !== null) await admin.del(`/api/projects/${projectId}/baselines/${baselineId}`)
  await admin.put(`/api/admin/users/${ba1Id}/biz`, { bizIds: ba1Biz })
})

const batch = (b: unknown) => ba1.post(`/api/projects/${projectId}/batch`, b) as Promise<{ createdIds: (number | null)[]; rejected: unknown[] }>

async function create(type: string, values: Record<string, unknown>): Promise<number> {
  const r = await batch({ creates: [{ type, values: { biz: bizId, ...values } }] })
  expect(r.rejected).toEqual([])
  return r.createdIds[0]!
}

type Note = { kind: string; changes: string | null; itemCode?: string }
const notes = async () => ((await dev1.get(`/api/projects/${projectId}/notifications`)) as { items: Note[] }).items
const bell = (page: Page) => page.locator('.bell').getByRole('button', { name: /^알림/ })

test('a link to a 테이블 past 설계 확정 raises one 영향확인 for the 프로그램 that uses it, naming the link', async ({ page }) => {
  // ba1's 연결 notes to dev1 fold into one unread note that names five links, so another spec's unread note would hide ours
  await dev1.post(`/api/projects/${projectId}/notifications/read-all`)
  const table = `TDL${t}`
  const tableId = await create('TABLE', { code: table, name: `설계 테이블 ${t}`, origin: 'NEW', owner: 'dev1' })
  const programId = await create('PROGRAM', { code: `PDL${t}`, name: `설계 프로그램 ${t}`, owner: 'dev1', origin: 'NEW' })
  await ba1.post('/api/links', { type: 'USES', fromId: programId, toId: tableId, attrs: { crud: 'R' } })
  const before = await create('BA_REQ', { name: `설계 전 요구사항 ${t}`, 'fields.content': '설계 전에 이어 붙입니다.' })
  const after = await create('BA_REQ', { name: `설계 뒤 요구사항 ${t}`, 'fields.content': '설계 뒤에 이어 붙입니다.' })
  const beforeCode = ((await ba1.get(`/api/items/${before}`)) as { code: string }).code
  const afterCode = ((await ba1.get(`/api/items/${after}`)) as { code: string }).code

  // before 설계 확정: a 연결 note, no 영향확인
  await ba1.post('/api/links', { type: 'REQ_ITEM', fromId: before, toId: tableId })
  await expect.poll(async () => (await notes()).filter((n) => n.kind === 'LINKED' && n.changes?.includes(`${table} 관련 요구사항 추가: ${beforeCode}`)).length)
    .toBe(1)
  expect(((await admin.get(`/api/items/${programId}/impact-count`)) as { count: number }).count).toBe(0)

  // 설계 확정 of this 업무 only, so no other spec's links change
  const stage = ((await admin.get(`/api/projects/${projectId}/baseline-stages`)) as { id: number; name: string }[]).find((s) => s.name === '설계 확정')!
  baselineId = ((await admin.post(`/api/projects/${projectId}/baselines`, { name: `설계 확정 ${t}`, stageId: stage.id, bizIds: [bizId] })) as { id: number }).id
  await dev1.post(`/api/projects/${projectId}/notifications/read-all`)

  await loginAs(page, 'dev1')
  await page.goto('/')
  await expect(bell(page)).toHaveAccessibleName('알림')
  await ba1.post('/api/links', { type: 'REQ_ITEM', fromId: after, toId: tableId })
  await expect(bell(page)).toHaveAccessibleName('알림 1건 읽지 않음')
  await bell(page).click()
  const panel = page.getByRole('dialog', { name: '알림' })
  const note = panel.getByRole('listitem').filter({ hasText: `${table}의 연결이 바뀌었습니다` }).first()
  await expect(note).toContainText('내 항목 1개를 다시 보세요')
  await expect(note).toContainText(`관련 요구사항 추가: ${afterCode}`)
  await shot(page, 'r2-bell-link-impact')
  expect(((await admin.get(`/api/items/${programId}/impact-count`)) as { count: number }).count).toBe(1)
})
