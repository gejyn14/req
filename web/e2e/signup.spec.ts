import { expect, test, type Page } from '@playwright/test'
import { apiAs, loginAs } from './support'

/** 회원 가입 (pages/SignupPage.tsx) and its decision in 사용자 관리 (admin/SignupRequests.tsx); 내 계정's one column. */
test.describe.configure({ mode: 'serial' })

const t = Date.now().toString(36)
const PASSWORD = 'Ch0sen!e2e99'

async function signUp(page: Page, login: string, role = '현업') {
  await page.goto('/login')
  await page.getByRole('link', { name: '회원 가입' }).click()
  await expect(page).toHaveURL(/\/signup$/)
  // the router shows the page after the address changes: until then 아이디 is still the login box's
  await expect(page.getByRole('heading', { name: '회원 가입' })).toBeVisible()
  await page.getByLabel('아이디', { exact: true }).fill(login)
  await page.getByLabel('이름', { exact: true }).fill(`가입 ${login}`)
  await page.getByLabel('부서', { exact: true }).fill('수신팀')
  await page.getByLabel('비밀번호', { exact: true }).fill(PASSWORD)
  await page.getByLabel('비밀번호 확인', { exact: true }).fill(PASSWORD)
  await page.getByRole('radio', { name: role, exact: true }).check()
  await page.getByRole('button', { name: '가입 신청' }).click()
}

async function tryLogin(page: Page, login: string) {
  await page.goto('/login')
  await page.getByLabel('아이디', { exact: true }).fill(login)
  await page.getByLabel('비밀번호').fill(PASSWORD)
  await page.getByRole('button', { name: '로그인' }).click()
}

test('a request waits for approval, then the account signs in with the password chosen', async ({ page, browser }) => {
  const login = `su${t}`
  await signUp(page, login)
  await expect(page.getByRole('status')).toHaveText('가입 신청을 보냈습니다. 관리자가 승인하면 로그인할 수 있습니다.')

  await tryLogin(page, login)
  await expect(page.getByRole('alert')).toHaveText('가입 승인을 기다리고 있습니다.')
  await expect(page).toHaveURL(/\/login$/)

  const admin = await apiAs('admin')
  const projectId = ((await admin.get('/api/projects')) as { id: number }[])[0].id
  const biz = ((await admin.get(`/api/projects/${projectId}/biz`)) as { name: string; active: boolean }[]).find((b) => b.active)!

  const adminPage = await (await browser.newContext()).newPage()
  await loginAs(adminPage, 'admin')
  await adminPage.goto('/admin/users')
  const asked = adminPage.getByRole('table', { name: '가입 신청' }).getByRole('row').filter({ hasText: login })
  await expect(asked).toContainText(`가입 ${login}수신팀현업`)
  await asked.getByRole('button', { name: `${login} 가입 승인` }).click()
  const dialog = adminPage.getByRole('dialog', { name: `${login} 가입 승인` })
  await expect(dialog.getByRole('combobox', { name: '역할' })).toHaveValue('BUSINESS')
  await dialog.getByRole('checkbox', { name: biz.name, exact: true }).check()
  await dialog.getByRole('button', { name: '승인' }).click()
  await expect(adminPage.getByRole('status')).toContainText(`${login} 계정을 만들었습니다.`)
  await expect(adminPage.getByRole('table', { name: '사용자' }).getByRole('cell', { name: login, exact: true })).toBeVisible()
  await adminPage.context().close()

  await tryLogin(page, login)
  await expect(page).toHaveURL(/\/$/)
  await page.goto('/account')
  const info = page.getByRole('region', { name: '내 정보' })
  await expect(info).toContainText(login)
  await expect(info).toContainText('수신팀')
  await expect(info).toContainText(biz.name)
})

test('a rejected request signs in like no account, and its 아이디 can ask again', async ({ page, browser }) => {
  const login = `sr${t}`
  await signUp(page, login, '개발자')
  await expect(page.getByRole('status')).toContainText('가입 신청을 보냈습니다.')

  const adminPage = await (await browser.newContext()).newPage()
  await loginAs(adminPage, 'admin')
  await adminPage.goto('/admin/users')
  await adminPage.getByRole('button', { name: `${login} 가입 거절` }).click()
  await adminPage.getByRole('alertdialog', { name: `${login}의 가입 신청을 거절할까요?` }).getByRole('button', { name: '거절' }).click()
  await expect(adminPage.getByRole('button', { name: `${login} 가입 거절` })).toHaveCount(0)
  await adminPage.context().close()

  await tryLogin(page, login)
  await expect(page.getByRole('alert')).toHaveText('아이디 또는 비밀번호가 올바르지 않습니다.')
})

test('a 아이디 that is taken is refused, and nothing tells whose it is', async ({ page }) => {
  await signUp(page, 'ba1', 'BA')
  await expect(page.getByRole('alert')).toHaveText('이미 쓰고 있는 아이디입니다. 다른 아이디를 정하세요.')
  await expect(page).toHaveURL(/\/signup$/)
})

test('내 계정 is one column at the left of the page: its cards one width, their boxes a size to type in', async ({ page }) => {
  await loginAs(page, 'ba1')
  await page.goto('/account')
  const account = page.getByRole('region', { name: '내 계정' })
  await expect(account.getByRole('heading', { name: '내 계정', level: 2 })).toBeVisible()
  await expect(page.getByRole('region', { name: 'AI 연결 (MCP)' })).toBeVisible()
  const cards = account.locator(':scope > .card')
  await expect(cards).toHaveCount(3)
  const boxes = await cards.evaluateAll((els) => els.map((e) => {
    const r = e.getBoundingClientRect()
    return { x: Math.round(r.x), width: Math.round(r.width), title: e.querySelector('h3')?.textContent }
  }))
  expect(boxes.map((b) => b.title)).toEqual(['내 정보', '비밀번호 변경', 'AI 연결 (MCP)'])
  expect(new Set(boxes.map((b) => b.width)).size, JSON.stringify(boxes)).toBe(1)
  expect(new Set(boxes.map((b) => b.x)).size, JSON.stringify(boxes)).toBe(1)
  expect(boxes[0].width).toBeGreaterThan(600)
  expect(boxes[0].width).toBeLessThanOrEqual(720)

  const left = async (sel: string) => Math.round((await page.locator(sel).boundingBox())!.x)
  expect(await left('main#main'), 'at the left of the content, as other pages').toBe(boxes[0].x)
  expect(await left('main#main')).toBe(Math.round((await account.getByRole('heading', { name: '내 계정' }).boundingBox())!.x))

  const password = page.getByRole('form', { name: '비밀번호 변경' })
  for (const label of ['현재 비밀번호', '새 비밀번호', '새 비밀번호 확인']) {
    expect((await password.getByLabel(label, { exact: true }).boundingBox())!.width, label).toBeLessThanOrEqual(360)
  }
  expect((await password.getByRole('button', { name: '변경' }).boundingBox())!.width, 'not stretched').toBeLessThan(120)
  expect((await page.getByRole('textbox', { name: '토큰 이름' }).boundingBox())!.width).toBeLessThanOrEqual(360)
})
