import { expect, test } from '@playwright/test'
import { apiAs, loginAs, type ApiClient } from './support'

test.describe.configure({ mode: 'serial' })

let ba1: ApiClient
let projectId: number
let programId: number
const t = Date.now()
const requirement = `등급별 한도를 조회 화면에서 보여준다 ${t}`

test.beforeAll(async () => {
  ba1 = await apiAs('ba1')
  projectId = ((await ba1.get('/api/projects')) as { id: number }[])[0].id
  const created = async (type: string, values: Record<string, unknown>, parentId?: number) => {
    const r = (await ba1.post(`/api/projects/${projectId}/batch`, { creates: [{ type, parentId, values }] })) as { createdIds: number[]; rejected: unknown[] }
    expect(r.rejected).toEqual([])
    return r.createdIds[0]
  }
  const ba = await created('BA_REQ', { name: `한도 조회 ${t}`, 'fields.content': requirement })
  programId = await created('PROGRAM', { code: `PGM${t}`, name: '한도 조회 프로그램' })
  const table = await created('TABLE', { code: `TB${t}`, name: '한도' })
  await created('TABLE_COLUMN', { code: 'GRADE_CD', name: '등급 코드', 'fields.data_type': 'VARCHAR2(2)' }, table)
  await created('TABLE_COLUMN', { code: 'LIMIT_AMT', name: '한도 금액', 'fields.data_type': 'NUMBER(15)' }, table)
  await ba1.post('/api/links', { type: 'REQ_ITEM', fromId: ba, toId: programId, attrs: {} })
  await ba1.post('/api/links', { type: 'USES', fromId: programId, toId: table, attrs: { crud: 'R' } })
})

test('dev1 opens a 프로그램\'s 명세 from its detail and reads the BA 요구사항 above it and the table it uses with its columns', async ({ page }) => {
  await loginAs(page, 'dev1')
  await page.goto(`/items/${programId}`)
  await page.getByLabel('항목 상세').getByRole('link', { name: '명세' }).click()

  await expect(page).toHaveURL(new RegExp(`/items/${programId}/spec$`))
  const above = page.getByRole('region', { name: 'BA 요구사항' })
  const root = page.getByRole('region', { name: `PGM${t} 한도 조회 프로그램` })
  const below = page.getByRole('region', { name: '테이블' })
  await expect(above).toContainText(requirement)
  await expect(root).toBeVisible()
  expect((await above.boundingBox())!.y).toBeLessThan((await root.boundingBox())!.y)
  expect((await root.boundingBox())!.y).toBeLessThan((await below.boundingBox())!.y)

  await expect(below).toContainText(`TB${t}`)
  await expect(below).toContainText('사용 · R')
  // a 테이블 card is folded to its head line until opened
  await below.getByRole('button', { name: `TB${t} 펼치기` }).click()
  const columns = below.getByRole('table', { name: `TB${t} 컬럼` })
  await expect(columns.getByRole('row')).toHaveCount(3)
  await expect(columns.getByRole('row').nth(1)).toContainText('GRADE_CD')
  await expect(columns.getByRole('row').nth(2)).toContainText('NUMBER(15)')
})

test('printed, the page leaves out the side nav, the top bar and its own buttons', async ({ page }) => {
  await loginAs(page, 'dev1')
  await page.goto(`/items/${programId}/spec`)
  const nav = page.getByRole('navigation', { name: '목록' })
  const print = page.getByRole('button', { name: '인쇄' })
  await expect(page.getByRole('region', { name: 'BA 요구사항' })).toContainText(requirement)
  await expect(nav).toBeVisible()
  await expect(print).toBeVisible()

  await page.emulateMedia({ media: 'print' })
  await expect(nav).toBeHidden()
  await expect(print).toBeHidden()
  await expect(page.getByRole('banner')).toBeHidden()
  await expect(page.getByRole('region', { name: '테이블' })).toBeVisible()
  await page.screenshot({ path: test.info().outputPath('spec-print.png'), fullPage: true })
})
