import { expect, test, type Page } from '@playwright/test'
import { apiAs, loginAs, type ApiClient } from './support'

test.describe.configure({ mode: 'serial' })

interface Note { kind: string; count: number; summary: string; read: boolean; opens: string }

let ba1: ApiClient
let projectId: number

test.beforeAll(async () => {
  ba1 = await apiAs('ba1')
  projectId = ((await ba1.get('/api/projects')) as { id: number }[])[0].id
})

async function signedIn(page: Page, login: string): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 })
  await loginAs(page, login)
  await expect(page.getByRole('heading', { level: 2, name: '내 할 일' })).toBeVisible()
}

test('biz1 sees the 현업 guide on 내 할 일, closes it, and it stays closed after a reload', async ({ page }) => {
  await (await apiAs('biz1')).del('/api/me/guide/dismissed') // shown, whatever ran before
  await signedIn(page, 'biz1')
  const card = page.getByRole('complementary', { name: '처음 안내' })
  await expect(card.getByRole('heading', { name: '현업 사용 안내' })).toBeVisible()
  await expect(card.getByRole('listitem')).toHaveCount(3)
  await expect(card).toContainText('BA가 확인을 요청하면 여기 확인 대기에 나타납니다.')

  await card.getByRole('button', { name: '안내 닫기' }).click()
  await expect(card).toHaveCount(0)
  await page.reload()
  await expect(page.getByRole('main').getByRole('region', { name: '확인 대기', exact: true })).toBeVisible()
  await expect(card).toHaveCount(0)

  // 안내 다시 보기 in 도움말 brings it back.
  await page.goto('/help')
  await page.getByRole('button', { name: '안내 다시 보기' }).click()
  await expect(page).toHaveURL(/\/$/)
  await expect(card.getByRole('heading', { name: '현업 사용 안내' })).toBeVisible()
  await card.getByRole('button', { name: '안내 닫기' }).click()
  await expect(card).toHaveCount(0)
})

test('? in the top bar of a list opens 도움말 at 목록, and 차례 leads on to the shortcuts of keymap.ts', async ({ page }) => {
  await signedIn(page, 'ba1')
  await page.goto('/lists/SCREEN')
  await expect(page.getByRole('grid', { name: '화면' })).toBeVisible()
  await page.getByRole('banner').getByRole('link', { name: '도움말' }).click()
  await expect(page).toHaveURL(/\/help#list$/)
  const list = page.getByRole('region', { name: '목록', exact: true })
  await expect(list).toBeInViewport()
  await expect(list.getByRole('listitem').first()).toContainText('편집')
  await page.getByRole('navigation', { name: '도움말 차례' }).getByRole('link', { name: '단축키' }).click()
  await expect(page).toHaveURL(/\/help#keys$/)
  await expect(page.getByRole('table', { name: '단축키' }).getByRole('row').nth(1)).toContainText(/Ctrl\+Z|⌘Z/)
})

test('ba1 pastes dev1 as 담당자 of 3 rows: dev1 gets one 알림 counting them, which opens 내 담당 항목', async ({ page, browser }) => {
  const dev1 = await apiAs('dev1')
  await dev1.post(`/api/projects/${projectId}/notifications/read-all`)
  const tag = `UL2${Date.now()}`
  const created = (await ba1.post(`/api/projects/${projectId}/batch`, {
    creates: [0, 1, 2].map((i) => ({ type: 'SCREEN', values: { name: `${tag} ${i}` } })),
  })) as { createdIds: number[]; rejected: unknown[] }
  expect(created.rejected).toEqual([])
  const ids = created.createdIds
  await ba1.post(`/api/projects/${projectId}/batch`, { moves: ids.map((id, i) => ({ itemId: id, afterId: i === 0 ? null : ids[i - 1] })) })

  await signedIn(page, 'ba1')
  await page.goto('/lists/SCREEN')
  await expect(page.locator('section.listpage[data-live="true"]')).toBeVisible()
  const key = await page.getByRole('columnheader', { name: '담당자', exact: true }).getAttribute('data-col')
  await page.locator(`[role=gridcell][data-r="0"][data-col="${key}"]`).click()
  await page.getByRole('textbox', { name: '셀 입력' }).evaluate((el) => {
    const data = new DataTransfer()
    data.setData('text/plain', '박개발\r\n박개발\r\n박개발\r\n')
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  })
  const dev1Id = ((await dev1.get('/api/auth/me')) as { id: number }).id
  await expect.poll(async () => Promise.all(ids.map(async (id) => ((await ba1.get(`/api/items/${id}`)) as { ownerId: number }).ownerId)))
    .toEqual([dev1Id, dev1Id, dev1Id])

  const unread = async () => ((await dev1.get(`/api/projects/${projectId}/notifications`)) as { items: Note[] }).items
    .filter((n) => n.kind === 'ASSIGNED' && !n.read)
  await expect.poll(unread).toEqual([expect.objectContaining({ count: 3, summary: '김민준님이 나를 항목 3개의 담당자로 정했습니다', opens: 'my-items' })])

  const d = await (await browser.newContext()).newPage()
  await signedIn(d, 'dev1')
  await d.getByRole('button', { name: /^알림 \d+건 읽지 않음$/ }).click()
  // An earlier run's note of the same words may still be listed, read: this run's names one of its rows.
  await d.getByRole('dialog', { name: '알림' }).getByRole('button', { name: new RegExp(`^김민준님이 나를 항목 3개의 담당자로 정했습니다 .*${tag}`) }).click()
  await expect(d).toHaveURL(/\/#my-items$/)
  const mine = d.getByRole('main').getByRole('region', { name: '내 담당 항목', exact: true })
  await expect(mine).toBeInViewport()
  for (let i = 0; i < 3; i++) await expect(mine).toContainText(`${tag} ${i}`)
})
