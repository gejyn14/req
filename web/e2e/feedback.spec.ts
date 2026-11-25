import { expect, test } from '@playwright/test'
import { loginAs } from './support'

test('biz1 sends 의견 from a list page; admin opens its page, marks it done, and sees biz1 active today', async ({ page, browser }) => {
  await loginAs(page, 'biz1')
  await page.goto('/lists/BIZ_REQ')
  await expect(page.locator('section.listpage[data-live="true"]')).toBeVisible()

  const button = page.getByRole('button', { name: '의견 보내기' })
  const dialog = page.getByRole('dialog', { name: '의견 보내기' })
  await button.click()
  await expect(dialog.getByLabel('의견')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(button).toBeFocused()

  const text = `저장 버튼이 어디 있는지 모르겠어요 ${Date.now()}`
  await button.click()
  await dialog.getByLabel('의견').fill(text)
  await dialog.getByRole('button', { name: '보내기' }).click()
  await expect(dialog.getByRole('status')).toContainText('고맙습니다')
  await dialog.getByRole('button', { name: '닫기' }).click()
  await expect(dialog).toBeHidden()

  const adminContext = await browser.newContext()
  const admin = await adminContext.newPage()
  await loginAs(admin, 'admin')
  const nav = admin.getByRole('navigation', { name: '목록' })
  await nav.getByRole('link', { name: '의견', exact: true }).click()
  const sent = admin.getByRole('table', { name: '의견' }).getByRole('row').filter({ hasText: text })
  await expect(sent).toContainText('최현업')
  await expect(sent.getByRole('link', { name: '/lists/BIZ_REQ' })).toHaveAttribute('href', '/lists/BIZ_REQ')
  await sent.getByRole('button', { name: '완료로 표시' }).click()
  await expect(sent).toHaveCount(0)

  await admin.getByRole('group', { name: '상태' }).getByRole('button', { name: '처리 완료' }).click()
  const done = admin.getByRole('table', { name: '의견' }).getByRole('row').filter({ hasText: text })
  await expect(done).toContainText('관리자 · ')
  await done.getByRole('link', { name: '/lists/BIZ_REQ' }).click()
  await expect(admin).toHaveURL(/\/lists\/BIZ_REQ$/)
  await expect(admin.locator('section.listpage[data-live="true"]')).toBeVisible()

  await nav.getByRole('link', { name: '사용 현황' }).click()
  await expect(admin.getByRole('status', { name: '요약' })).toContainText('오늘 접속')
  const today = admin.getByRole('table', { name: '일별 접속 사용자' }).locator('tbody tr').first()
  const headers = await admin.getByRole('table', { name: '일별 접속 사용자' }).locator('thead th').allTextContents()
  const business = Number(await today.locator('th, td').nth(headers.indexOf('현업')).textContent())
  const admins = Number(await today.locator('th, td').nth(headers.indexOf('관리자')).textContent())
  expect(business, 'biz1 counts as a 현업 active today').toBeGreaterThanOrEqual(1)
  expect(admins, 'and the admin reading the page').toBeGreaterThanOrEqual(1)
  await adminContext.close()
})
