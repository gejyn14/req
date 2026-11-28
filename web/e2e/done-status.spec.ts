import { expect, test, type Locator, type Page } from '@playwright/test'
import { apiAs, loginAs, type ApiClient } from './support'

/**
 * 작성완료 (req.flow.Transitions): a 엔터티 with its 필수 칸 empty cannot be set to 작성완료, and its cell says which;
 * filled, it can; set back, it asks why and the reason stays as a comment on the row. The BA 요구사항 it is linked to
 * shows its 구현 진행 the whole way.
 */
test.describe.configure({ mode: 'serial' })

const t = Date.now()
const CODE = `DN${t}`
let ba1: ApiClient
let projectId: number
let entityId: number
let baId: number

const batch = (b: unknown) => ba1.post(`/api/projects/${projectId}/batch`, b) as Promise<{ createdIds: (number | null)[]; rejected: { code: string }[] }>

test.beforeAll(async () => {
  ba1 = await apiAs('ba1')
  projectId = ((await ba1.get('/api/projects')) as { id: number }[])[0].id
  const r = await batch({ creates: [{ type: 'ENTITY', values: { code: CODE, name: `원장 계좌 ${t}` } }, { type: 'BA_REQ', values: { name: `계좌 원장 ${t}` } }] })
  expect(r.rejected).toEqual([])
  ;[entityId, baId] = r.createdIds as number[]
  await batch({ moves: [{ itemId: entityId, afterId: null }] })
  await ba1.post('/api/links', { type: 'REQ_ITEM', fromId: baId, toId: entityId })
})

async function statusCell(page: Page): Promise<Locator> {
  await page.goto('/lists/ENTITY')
  await expect(page.locator('section.listpage[data-live="true"]')).toBeVisible()
  const grid = page.getByRole('grid', { name: '엔터티' })
  const key = await grid.getByRole('columnheader', { name: '상태', exact: true }).first().getAttribute('data-col')
  const row = await grid.locator(`[role=gridcell][data-col="code"]`, { hasText: CODE }).first().getAttribute('data-r')
  return grid.locator(`[role=gridcell][data-r="${row}"][data-col="${key}"]`).first()
}

async function choose(page: Page, cell: Locator, status: string) {
  await cell.click()
  await page.keyboard.type(status)
  await page.keyboard.press('Enter')
}

const build = async (page: Page) => {
  await page.goto(`/items/${baId}`)
  return page.getByRole('group', { name: '구현 진행' })
}

test('a 엔터티 becomes 작성완료 only with its 필수 칸 filled, and leaving it asks why and keeps the reason as a comment', async ({ page }) => {
  await loginAs(page, 'ba1')
  await expect(await build(page)).toContainText('연결된 산출물 1건 중 0건이 작성완료입니다.')

  let cell = await statusCell(page)
  await choose(page, cell, '작성완료')
  await expect(page.locator('.toast', { hasText: '필수 칸이 비어 있습니다: 설명' })).toBeVisible()
  await expect(cell).toHaveClass(/rejected/)
  await expect(cell).not.toHaveText('작성완료')

  await batch({ edits: [{ itemId: entityId, field: 'fields.description', value: '계좌별 원장 잔고' }] })
  cell = await statusCell(page)
  await choose(page, cell, '작성완료')
  await expect(cell).toHaveText('작성완료')
  await expect.poll(async () => ((await ba1.get(`/api/items/${entityId}`)) as { status: string }).status).toBe('작성완료')
  await expect(await build(page)).toContainText('1/1')

  cell = await statusCell(page)
  await choose(page, cell, '작성중')
  const ask = page.getByRole('dialog', { name: '작성완료에서 작성중으로 바꾸기' })
  await expect(ask).toContainText('사유가 이 항목의 댓글로 남습니다')
  await ask.getByLabel('사유').fill('속성 정의가 바뀌었습니다')
  await ask.getByRole('button', { name: '바꾸기' }).click()
  await expect(ask).toBeHidden()
  await expect(cell).toHaveText('작성중')
  await expect.poll(async () => ((await ba1.get(`/api/items/${entityId}/comments`)) as { comments: { body: string }[] }[]).flatMap((th) => th.comments.map((c) => c.body)))
    .toContain('작성완료 해제: 속성 정의가 바뀌었습니다')
  await expect(await build(page)).toContainText('연결된 산출물 1건 중 0건이 작성완료입니다.')
})
