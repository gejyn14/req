import { expect, test } from '@playwright/test'
import { apiAs, loginAs, type ApiClient } from './support'

test.describe.configure({ mode: 'serial' })

let admin: ApiClient
let ba1: ApiClient
let projectId: number
const t = Date.now()
const first = `문서 ${t} 가 한도 조회`
const second = `문서 ${t} 나 주문 등록`
const requirement = `등급별 한도를 조회 화면에서 보여준다 ${t}`
const baselineName = `문서 기준선 ${t}`
let firstId: number
let firstCode: string
let screenCode: string
let baselineId: number | null = null

/** A 1x1 PNG. */
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c63f8cfc0f01f0005000201e5272ade0000000049454e44ae426082', 'hex')

test.beforeAll(async () => {
  admin = await apiAs('admin')
  ba1 = await apiAs('ba1')
  projectId = ((await ba1.get('/api/projects')) as { id: number }[])[0].id
  const created = async (type: string, values: Record<string, unknown>) => {
    const r = (await ba1.post(`/api/projects/${projectId}/batch`, { creates: [{ type, values }] })) as { createdIds: number[]; rejected: unknown[] }
    expect(r.rejected).toEqual([])
    return r.createdIds[0]
  }
  firstId = await created('BA_REQ', { name: first, 'fields.content': requirement })
  await created('BA_REQ', { name: second })
  const screenId = await created('SCREEN', { code: `SCR${t}`, name: '한도 조회 화면' })
  await ba1.post('/api/links', { type: 'REQ_ITEM', fromId: firstId, toId: screenId, attrs: {} })
  firstCode = ((await ba1.get(`/api/items/${firstId}`)) as { code: string }).code
  screenCode = `SCR${t}`
})

test.afterAll(async () => {
  await admin.put(`/api/admin/projects/${projectId}/print-template`, { titleFormat: '{프로젝트} {목록} 정의서', company: '', header: '', footer: '', logoId: null })
  if (baselineId !== null) await admin.del(`/api/projects/${projectId}/baselines/${baselineId}`)
})

test('the 관리자 sets the print template in 프로젝트 관리: each line saves as it is left, and a picture becomes the logo', async ({ page }) => {
  await loginAs(page, 'admin')
  await page.goto('/admin/project')
  const title = page.getByRole('textbox', { name: '문서 제목 형식' })
  await title.fill('{목록} 정의서 ({기준선})')
  await expect(page.getByText(/^예: 화면 정의서 · /)).toBeVisible()
  await page.getByRole('textbox', { name: '회사·부서' }).click()
  await expect(page.getByText(/^저장됨 · /)).toBeVisible()
  await page.getByRole('textbox', { name: '회사·부서' }).fill('E2E증권 IT기획부')
  await page.getByRole('textbox', { name: '머리말' }).fill('대외비 · {업무}')
  await page.getByRole('textbox', { name: '꼬리말' }).fill('{프로젝트} 요구사항')
  await page.getByRole('textbox', { name: '꼬리말' }).blur()
  await page.getByLabel('로고 파일').setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: PNG })
  await expect(page.getByRole('img', { name: '로고 logo.png' })).toBeVisible()
  const saved = (await ba1.get(`/api/projects/${projectId}/print-template`)) as { company: string; footer: string; logo: { id: number } | null }
  expect(saved.company).toBe('E2E증권 IT기획부')
  expect(saved.footer).toBe('{프로젝트} 요구사항')
  expect(saved.logo).not.toBeNull()
})

test('ba1 opens 문서로 보기 from a list: its rows under the list\'s view, the body, the links as chips, and a printed cover and pages', async ({ page }) => {
  await loginAs(page, 'ba1')
  // the list's view as ba1 left it: only this spec's rows, by name from last to first
  await page.evaluate((name) => localStorage.setItem('req.view.BA_REQ', JSON.stringify({
    viewId: null, view: { columns: [], frozen: 2, sort: [{ key: 'name', dir: 'desc' }], filters: [{ key: 'name', op: 'contains', value: name }], groupBy: null, rowLines: 1 },
  })), `문서 ${t}`)
  await page.goto('/lists/BA_REQ')
  await expect(page.getByLabel('건수')).toContainText('2')
  await page.getByRole('link', { name: '문서로 보기' }).click()
  await expect(page).toHaveURL(/\/lists\/BA_REQ\/document/)

  const toc = page.getByRole('navigation', { name: '목차' })
  await expect(toc.getByRole('link')).toHaveText([new RegExp(second), new RegExp(first)])
  await expect(page.getByLabel('건수')).toHaveText('2건')
  const section = page.getByRole('region', { name: `${firstCode} ${first}` })
  await expect(section).toContainText(requirement)
  await expect(section.getByRole('link', { name: screenCode })).toHaveAttribute('href', /\/items\/\d+$/)
  const cover = page.getByRole('region', { name: '표지' })
  await expect(cover.getByRole('heading', { name: 'BA 요구사항 정의서' })).toBeVisible()
  await expect(cover).toContainText('E2E증권 IT기획부')
  await expect(page).toHaveTitle(/BA 요구사항 정의서/)

  await page.emulateMedia({ media: 'print' })
  await expect(page.getByRole('navigation', { name: '목록' })).toBeHidden()
  await expect(page.getByRole('button', { name: '인쇄' })).toBeHidden()
  await expect(cover.getByRole('img', { name: '로고' })).toBeVisible()
  // {업무} reads the 업무 the list is under (ba1's top bar has theirs)
  await expect(page.locator('.dochead')).toHaveText(/^대외비 · [^{}]+$/)
  await expect(page.locator('.docfoot')).toHaveText(/요구사항$/)
  // the cover and the 목차 are pages of their own, then the sections
  const pdf = await page.pdf({ format: 'A4' })
  expect((pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) ?? []).length).toBeGreaterThanOrEqual(3)
})

test('picked 기준선, the document is the list as the 기준선 froze it, marked as of it', async ({ page }) => {
  baselineId = ((await admin.post(`/api/projects/${projectId}/baselines`, { name: baselineName })) as { id: number }).id
  await ba1.post(`/api/projects/${projectId}/batch`, { edits: [{ itemId: firstId, field: 'name', value: `${first} 바뀜` }] })
  await loginAs(page, 'ba1')
  await page.evaluate((name) => localStorage.setItem('req.view.BA_REQ', JSON.stringify({
    viewId: null, view: { columns: [], frozen: 2, sort: [], filters: [{ key: 'name', op: 'contains', value: name }], groupBy: null, rowLines: 1 },
  })), `문서 ${t}`)
  await page.goto('/lists/BA_REQ/document')
  await expect(page.getByRole('region', { name: `${firstCode} ${first} 바뀜` })).toBeVisible()

  await page.getByRole('combobox', { name: '기준선' }).selectOption(String(baselineId))
  await expect(page.getByRole('status').filter({ hasText: `기준선 ${baselineName} 기준` })).toBeVisible()
  await expect(page.getByRole('region', { name: `${firstCode} ${first}`, exact: true })).toBeVisible()
  await expect(page.getByRole('region', { name: '표지' }).getByRole('heading')).toHaveText(`BA 요구사항 정의서 (${baselineName})`)
  await page.emulateMedia({ media: 'print' })
  await expect(page.locator('.dochead')).toContainText(`기준선 ${baselineName} 기준`)
})
