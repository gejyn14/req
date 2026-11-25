import { expect, test, type Locator, type Page } from '@playwright/test'
import { apiAs, loginAs, type ApiClient } from './support'

test.describe.configure({ mode: 'serial' })

let admin: ApiClient
let projectId: number
/** Two 업무 made for this run, so a filtered 추적표 shows this run's items and nothing else. */
let here: { id: number; name: string }
let there: { id: number; name: string }
const t = Date.now()
const codes = {
  goal: `GOAL-${t}`, biz: `REQ-H-${t}`, ba: `REQ-B-${t}`, screen: `SCR-${t}`, program: `PGM-${t}`, test: `UT-${t}`,
  lone: `REQ-H-${t}-1`, elsewhere: `REQ-H-${t}-2`,
}
const ids: Record<keyof typeof codes, number> = {} as Record<keyof typeof codes, number>

/** The 추적표's columns, left to right: 원장 목표, 현업 and BA 요구사항 (코드, 이름, 상태 each), the 산출물, 단위테스트. */
const COLUMN = { goal: 0, biz: 1, bizName: 2, ba: 4, baName: 5, entity: 7, screen: 8, program: 9, interface: 10, table: 11, test: 12 }

async function create(key: keyof typeof codes, type: string, name: string, biz: number): Promise<void> {
  const r = (await admin.post(`/api/projects/${projectId}/batch`, { creates: [{ type, values: { code: codes[key], name, biz } }] })) as {
    createdIds: (number | null)[]
    rejected: unknown[]
  }
  expect(r.rejected).toEqual([])
  ids[key] = r.createdIds[0]!
}

const link = (type: string, from: keyof typeof codes, to: keyof typeof codes) =>
  admin.post('/api/links', { type, fromId: ids[from], toId: ids[to] })

test.beforeAll(async () => {
  admin = await apiAs('admin')
  projectId = ((await (await apiAs('ba1')).get('/api/projects')) as { id: number }[])[0].id
  const biz = (code: string, name: string) =>
    admin.post(`/api/admin/projects/${projectId}/biz`, { code, name }) as Promise<{ id: number; name: string }>
  here = await biz(`M${t}`, `추적 ${t}`)
  there = await biz(`N${t}`, `다른 추적 ${t}`)

  // GOAL → 현업 → BA → 화면 and 프로그램, 프로그램 → 단위테스트; a 현업 요구사항 with no BA 요구사항 in each 업무.
  await create('goal', 'GOAL', '추적 목표', here.id)
  await create('biz', 'BIZ_REQ', '추적 현업 요구사항', here.id)
  await create('ba', 'BA_REQ', '추적 BA 요구사항', here.id)
  await create('screen', 'SCREEN', '추적 화면', here.id)
  await create('program', 'PROGRAM', '추적 프로그램', here.id)
  await create('test', 'UNIT_TEST', '추적 단위테스트', here.id)
  await create('lone', 'BIZ_REQ', '외톨이 현업 요구사항', here.id)
  await create('elsewhere', 'BIZ_REQ', '다른 업무의 현업 요구사항', there.id)
  await link('GOAL_REQ', 'goal', 'biz')
  await link('REFINES', 'biz', 'ba')
  await link('REQ_ITEM', 'ba', 'screen')
  await link('REQ_ITEM', 'ba', 'program')
  await link('TESTS', 'program', 'test')
})

async function openMatrix(page: Page, query: string): Promise<Locator> {
  await loginAs(page, 'admin')
  await page.goto(`/trace-matrix${query}`)
  const matrix = page.getByRole('table', { name: '요구사항추적표' })
  await expect(matrix).toBeVisible()
  return matrix
}

const bodyRows = (table: Locator) => table.locator('tbody tr:not(.spacer)')

test('a traced chain is one row with each item in its column, and a code opens its item', async ({ page }) => {
  const matrix = await openMatrix(page, `?biz=${here.id}`)
  await expect(page.getByRole('search', { name: '추적표 필터' }).getByLabel('업무')).toHaveValue(String(here.id))
  const row = bodyRows(matrix).filter({ hasText: codes.ba })
  await expect(row).toHaveCount(1)
  const cell = (column: keyof typeof COLUMN) => row.locator('td').nth(COLUMN[column])
  await expect(cell('goal')).toHaveText(new RegExp(codes.goal))
  await expect(cell('biz')).toHaveText(new RegExp(codes.biz))
  await expect(cell('bizName')).toHaveText('추적 현업 요구사항')
  await expect(cell('ba')).toHaveText(new RegExp(codes.ba))
  await expect(cell('screen')).toHaveText(new RegExp(codes.screen))
  await expect(cell('program')).toHaveText(new RegExp(codes.program))
  await expect(cell('test')).toHaveText(new RegExp(codes.test))
  for (const empty of ['entity', 'interface', 'table'] as const) await expect(cell(empty)).toHaveText('')
  await expect(cell('screen').getByRole('link', { name: `${codes.screen} 연결 보기` })).toHaveAttribute('href', `/items/${ids.screen}/trace`)

  await cell('program').getByRole('link', { name: codes.program, exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`/items/${ids.program}$`))
  await expect(page.getByRole('region', { name: '항목 상세' }).locator('.tcode')).toHaveText(codes.program)
})

test('a 현업 요구사항 no BA 요구사항 refines is listed under its gap, and the 업무 filter narrows rows and gaps', async ({ page }) => {
  const matrix = await openMatrix(page, `?biz=${here.id}`)
  // This 업무's rows: the chain, and the lone 현업 요구사항 on a row of its own.
  await expect(bodyRows(matrix)).toHaveCount(2)
  await expect(bodyRows(matrix).filter({ hasText: codes.lone })).toHaveCount(1)
  await expect(bodyRows(matrix).filter({ hasText: codes.elsewhere })).toHaveCount(0)

  await page.getByRole('tab', { name: /누락 점검/ }).click()
  const kinds = page.getByRole('tablist', { name: '누락 종류' })
  await kinds.getByRole('tab', { name: /BA 요구사항 없는 현업 요구사항/ }).click()
  await expect(kinds.getByRole('tab', { name: /BA 요구사항 없는 현업 요구사항/ })).toHaveText('BA 요구사항 없는 현업 요구사항 1')
  const gap = page.getByRole('table', { name: 'BA 요구사항 없는 현업 요구사항' })
  await expect(bodyRows(gap)).toHaveCount(1)
  await expect(bodyRows(gap).first()).toContainText(codes.lone)
  await expect(bodyRows(gap).first()).toContainText(here.name)

  await page.getByRole('search', { name: '추적표 필터' }).getByLabel('업무').selectOption(String(there.id))
  await expect(page).toHaveURL(new RegExp(`biz=${there.id}`))
  await expect(bodyRows(gap)).toHaveCount(1)
  await expect(bodyRows(gap).first()).toContainText(codes.elsewhere)
  await page.getByRole('tab', { name: /^추적표/ }).click()
  await expect(bodyRows(matrix)).toHaveCount(1)
  await expect(bodyRows(matrix).first()).toContainText(codes.elsewhere)
})
