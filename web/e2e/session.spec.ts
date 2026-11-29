import { expect, test } from '@playwright/test'
import { apiAs, SEED_PASSWORD } from './support'

test('a link opened with no session comes back to its page after login, not to 내 할 일', async ({ page }) => {
  const biz1 = await apiAs('biz1')
  const projectId = ((await biz1.get('/api/projects')) as { id: number }[])[0].id
  const list = (await biz1.get(`/api/projects/${projectId}/items?type=SCREEN`)) as { items: { id: number }[] }
  const at = `/items/${list.items[0].id}?tab=history`

  await page.goto(at)
  await expect(page).toHaveURL(/\/login\?next=/)
  await expect(page.getByText('로그인하면 보던 화면으로 돌아갑니다.')).toBeVisible()
  await page.getByLabel('아이디', { exact: true }).fill('biz1')
  await page.getByLabel('비밀번호', { exact: true }).fill(SEED_PASSWORD)
  await page.getByRole('button', { name: '로그인' }).click()
  await expect(page).toHaveURL(new RegExp(`${at.replace('?', '\\?')}$`))
})

test('a session that ends while writing asks to log in over the page, and what was typed after is saved', async ({ page }) => {
  await page.goto('/login')
  await page.getByLabel('아이디', { exact: true }).fill('biz1')
  await page.getByLabel('비밀번호', { exact: true }).fill(SEED_PASSWORD)
  await page.getByRole('button', { name: '로그인' }).click()
  await page.goto('/write')
  const main = page.getByRole('main')
  const name = `세션 만료 시험 ${Date.now()}`
  await main.getByLabel(/^요구사항 이름/).fill(name)
  const body = main.getByRole('textbox', { name: '요구 내용' })
  await body.click()
  await page.keyboard.type('첫 문단은 저장됩니다.')
  const saved = main.locator('.wactions').getByRole('status')
  await expect(saved).toHaveText(/^저장됨/)
  await expect(page).toHaveURL(/\/write\/\d+$/)
  const id = Number(new URL(page.url()).pathname.split('/').pop())

  // The session ends (30 idle minutes in real life): the browser no longer holds it.
  await page.context().clearCookies({ name: 'JSESSIONID' })
  await page.keyboard.press('Enter')
  await page.keyboard.type('회의 다녀와서 이어 쓴 두 번째 문단입니다.')

  const again = page.getByRole('dialog', { name: '오래 쉬어서 로그인이 풀렸습니다' })
  await expect(again).toBeVisible()
  await expect(page).toHaveURL(new RegExp(`/write/${id}$`))
  await expect(again.getByLabel('아이디', { exact: true })).toHaveValue('biz1')
  await again.getByLabel('비밀번호', { exact: true }).fill(SEED_PASSWORD)
  await again.getByRole('button', { name: '로그인하고 이어 쓰기' }).click()
  await expect(again).toHaveCount(0)
  await expect(saved).toHaveText(/^저장됨/)

  const biz1 = await apiAs('biz1')
  await expect.poll(async () => ((await biz1.get(`/api/items/${id}`)) as { fields: { content?: { text: string } } }).fields.content?.text)
    .toContain('회의 다녀와서 이어 쓴 두 번째 문단입니다.')
})
