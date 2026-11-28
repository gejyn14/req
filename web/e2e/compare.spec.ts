import { expect, test, type Locator, type Page } from '@playwright/test'
import { apiAs, loginAs, type ApiClient } from './support'

// K4: the PM sets this week's 현황 beside last week's, and a team freezes a 기준선 of its own 업무.
test.describe.configure({ mode: 'serial' })

interface Biz {
  id: number
  name: string
}

let admin: ApiClient
let projectId: number
const t = Date.now()
let seven: Biz
let three: Biz
let five: Biz
const ids: Record<string, number> = {}

/** The Seoul date `days` from today, as the server names a day. */
function seoulDate(days: number): string {
  const d = new Date(`${new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(new Date())}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

async function screen(key: string, biz: Biz, done: boolean): Promise<void> {
  const values = { code: `K4-${key}-${t}`, name: `${biz.name} ${key}`, biz: biz.id, ...(done ? { 'fields.screen_type': '조회', 'fields.content': '조회한다' } : {}) }
  const r = (await admin.post(`/api/projects/${projectId}/batch`, { creates: [{ type: 'SCREEN', values }] })) as {
    createdIds: (number | null)[]
    rejected: unknown[]
  }
  expect(r.rejected).toEqual([])
  ids[key] = r.createdIds[0]!
}

async function cell(scope: Page | Locator, row: number, label: string): Promise<Locator> {
  const key = await scope.getByRole('columnheader', { name: label, exact: true }).first().getAttribute('data-col')
  return scope.locator(`[role=gridcell][data-r="${row}"][data-col="${key}"]`).first()
}

test.beforeAll(async () => {
  admin = await apiAs('admin')
  projectId = ((await admin.get('/api/projects')) as { id: number }[])[0].id
  const biz = (code: string, name: string) => admin.post(`/api/admin/projects/${projectId}/biz`, { code, name }) as Promise<Biz>
  seven = await biz(`K7${t}`, `업무 7 ${t}`)
  three = await biz(`K3${t}`, `업무 3 ${t}`)
  five = await biz(`K5${t}`, `업무 5 ${t}`)
  await screen('7a', seven, false)
  await screen('7b', seven, true)
  await screen('3a', three, true)
  await screen('3b', three, false)
  await screen('5a', five, true)
  await screen('5b', five, false)
  // Last week's night saw 업무 7 with one of its two 화면 written; this week the other is written too.
  await admin.post(`/api/e2e/projects/${projectId}/status-records?day=${seoulDate(-7)}`)
  const edit = (field: string, value: string) => ({ itemId: ids['7a'], field, value })
  const r = (await admin.post(`/api/projects/${projectId}/batch`, { edits: [edit('fields.screen_type', '조회'), edit('fields.content', '조회한다')] })) as {
    rejected: unknown[]
  }
  expect(r.rejected).toEqual([])
  for (const b of (await admin.get(`/api/projects/${projectId}/baselines`)) as { id: number; name: string }[]) {
    if (b.name === '현행 확정') await admin.del(`/api/projects/${projectId}/baselines/${b.id}`)
  }
})

test('the PM sets the 현황 beside 지난주 and reads 업무 7\'s 화면 완료율 then and now', async ({ page }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await loginAs(page, 'admin')
  await page.goto('/status')
  await expect(page.getByRole('table', { name: '현업 요구사항' })).toBeVisible()
  await page.getByRole('toolbar', { name: '업무' }).getByRole('button', { name: seven.name, exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`/status\\?biz=${seven.id}$`))
  await page.getByRole('combobox', { name: '비교 기준' }).selectOption('week')
  await expect(page).toHaveURL(new RegExp(`/status\\?biz=${seven.id}&compare=week$`))
  await expect(page.getByLabel('비교 기준 설명')).toHaveText(`비교 기준: 지난주 (${seoulDate(-7)} 기록). 숫자 아래 줄은 그때 숫자와 증감입니다. 그때와 지금이 모두 0이면 비워 둡니다.`)
  await page.getByRole('group', { name: '문서화 산출물 종류' }).getByRole('button', { name: /^화면 / }).click()
  await expect(page.getByRole('table', { name: '화면 문서화' }).getByRole('rowheader')).toHaveText([seven.name, '합계'])
  const rate = page.getByRole('table', { name: '화면 문서화' }).getByLabel(`${seven.name} 화면 완료율`)
  await expect(rate).toHaveText('100%50% · +50%p')
  await expect(rate.locator('.sthen')).toHaveText('50% · +50%p')
  await expect(page.getByRole('table', { name: '화면 문서화' }).getByRole('cell', { name: `${seven.name} 화면 전체`, exact: true })).toHaveText('22 · 0')
  await page.screenshot({ path: info.outputPath('status-compare-1440.png'), fullPage: true })
})

test('admin takes 현행 확정 of 업무 3 only; its 화면 list holds 업무 3\'s rows alone; the list compared with it marks 업무 5\'s rows 기준선 밖', async ({ page }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await loginAs(page, 'admin')
  await page.goto('/baselines')
  // the list first: when it comes back empty the page puts 현행 기준선 in the name, which would land in the middle of a fill
  await expect(page.getByRole('table', { name: '기준선 목록' }).or(page.getByText('아직 기준선이 없습니다.'))).toBeVisible()
  await page.getByLabel('새 기준선 이름').fill('현행 확정')
  await page.getByRole('combobox', { name: '단계' }).selectOption({ label: '현행 확정' })
  const scope = page.getByRole('group', { name: '담을 업무' })
  await scope.getByRole('radio', { name: '고른 업무만' }).check()
  await scope.getByRole('checkbox', { name: three.name, exact: true }).check()
  await page.screenshot({ path: info.outputPath('baseline-scope-form-1440.png'), fullPage: true })
  await page.getByRole('button', { name: '기준선 만들기' }).click()
  const row = page.getByRole('table', { name: '기준선 목록' }).getByRole('row', { name: '현행 확정', exact: true })
  await expect(row.getByRole('cell').nth(2)).toHaveText(three.name)
  await expect(row.getByRole('cell').nth(5)).toHaveText('2')
  await page.getByRole('combobox', { name: '업무로 거르기' }).selectOption({ label: five.name })
  await expect(row).toHaveCount(0)
  await page.getByRole('combobox', { name: '업무로 거르기' }).selectOption({ label: three.name })
  await expect(row).toBeVisible()
  await page.screenshot({ path: info.outputPath('baselines-by-biz-1440.png'), fullPage: true })

  await row.getByRole('link', { name: '화면', exact: true }).click()
  const frozen = page.getByRole('grid', { name: '화면 (기준선)' })
  await expect(frozen).toBeVisible()
  await expect(page.getByLabel('담은 업무')).toHaveText(`업무 ${three.name}만 담았습니다`)
  await expect(page.getByLabel('건수')).toHaveText('2건 · 읽기 전용')
  await expect(await cell(frozen, 0, '화면ID')).toHaveText(`K4-3a-${t}`)
  await expect(await cell(frozen, 1, '화면ID')).toHaveText(`K4-3b-${t}`)
  await page.screenshot({ path: info.outputPath('baseline-scoped-list-1440.png') })

  const baseline = ((await admin.get(`/api/projects/${projectId}/baselines`)) as { id: number; name: string }[]).find((b) => b.name === '현행 확정')!
  await page.goto('/lists/SCREEN')
  await expect(page.locator('section.listpage[data-live="true"]')).toBeVisible()
  await page.getByRole('combobox', { name: '업무' }).selectOption({ label: five.name })
  const grid = page.getByRole('grid', { name: '화면' })
  await expect(await cell(grid, 0, '화면ID')).toHaveText(`K4-5a-${t}`)
  await page.getByRole('button', { name: '기준선 비교', exact: true }).click()
  const controls = page.getByRole('group', { name: '기준선 비교' })
  await controls.getByLabel('비교할 시점').selectOption(String(baseline.id))
  await expect(controls.getByLabel('비교 결과')).toContainText('기준선 밖')
  await expect(await cell(grid, 0, '비교')).toHaveText('기준선 밖')
  await expect(await cell(grid, 1, '비교')).toHaveText('기준선 밖')
  await page.screenshot({ path: info.outputPath('list-compare-outside-1440.png') })

  await page.getByRole('combobox', { name: '업무' }).selectOption({ label: three.name })
  await expect(await cell(grid, 0, '화면ID')).toHaveText(`K4-3a-${t}`)
  await expect(await cell(grid, 0, '비교')).toHaveText('')
})
