import { expect, test } from '@playwright/test'
import { apiAs, loginAs, type ApiClient } from './support'

test.describe.configure({ mode: 'serial' })

let ba1: ApiClient
let projectId: number

test.beforeAll(async () => {
  ba1 = await apiAs('ba1')
  projectId = ((await ba1.get('/api/projects')) as { id: number }[])[0].id
})

async function create(type: string, values: Record<string, unknown>): Promise<number> {
  const r = (await ba1.post(`/api/projects/${projectId}/batch`, { creates: [{ type, values }] })) as { createdIds: (number | null)[]; rejected: unknown[] }
  expect(r.rejected).toEqual([])
  return r.createdIds[0]!
}

/** Two random Hangul syllables: a substring no other test data holds. */
function syllables(): string {
  const one = () => String.fromCharCode(0xac00 + Math.floor(Math.random() * 11172))
  return one() + one()
}

test('Ctrl+K focuses the top-bar search; a two-syllable Hangul substring finds the item, Enter opens it, 연결 보기 opens its trace', async ({ page }) => {
  const s = syllables()
  const id = await create('SCREEN', { code: `SRCH${Date.now()}`, name: `탐색${s}화면` })
  await loginAs(page, 'ba1')
  await page.goto('/')
  const box = page.getByRole('combobox', { name: '검색' })
  await expect(box).toBeVisible() // the shell has started: a key pressed before that has no listener yet
  await page.keyboard.press('ControlOrMeta+k')
  await expect(box).toBeFocused()
  await box.fill(s)
  const hit = page.getByRole('listbox', { name: '검색 결과' }).getByRole('option', { name: new RegExp(`탐색${s}화면`) })
  await expect(hit).toBeVisible()
  await box.press('Enter')
  await expect(page).toHaveURL(new RegExp(`/items/${id}$`))

  await page.keyboard.press('ControlOrMeta+k')
  await box.fill(s)
  await expect(hit).toBeVisible()
  await hit.getByRole('button', { name: /연결 보기/ }).click()
  await expect(page).toHaveURL(new RegExp(`/items/${id}/trace$`))
})

test('Esc closes the result list and gives the focus back', async ({ page }) => {
  const s = syllables()
  await create('SCREEN', { code: `SRCE${Date.now()}`, name: `탐색${s}둘` })
  await loginAs(page, 'ba1')
  await page.goto('/lists/SCREEN')
  await expect(page.locator('section.listpage[data-live="true"]')).toBeVisible()
  const before = page.getByRole('combobox', { name: '업무' })
  await before.focus()
  await page.keyboard.press('ControlOrMeta+k')
  const box = page.getByRole('combobox', { name: '검색' })
  await box.fill(s)
  await expect(page.getByRole('listbox', { name: '검색 결과' }).getByRole('option').first()).toBeVisible()
  await box.press('Escape')
  await expect(page.getByRole('listbox', { name: '검색 결과' })).toBeHidden()
  await expect(before).toBeFocused()
})

test('the link editor finds its target by a name substring through the search', async ({ page }) => {
  const s = syllables()
  const sid = await create('SCREEN', { code: `SRCL${Date.now()}`, name: '링크 화면' })
  const code = `SRCP${Date.now()}`
  await create('PROGRAM', { code, name: `대상${s}프로그램` })
  await loginAs(page, 'ba1')
  await page.goto(`/items/${sid}`)
  await page.getByRole('tab', { name: '연결' }).click()
  await page.getByLabel('연결 종류').selectOption({ label: '사용 (프로그램)' })
  await page.getByLabel('연결할 항목').fill(s)
  await page.getByRole('option', { name: new RegExp(code) }).click()
  await page.getByRole('button', { name: '연결 추가' }).click()
  await expect(page.getByRole('list', { name: '이 항목의 연결' })).toContainText(code)
})
