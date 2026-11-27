import { expect, test, type Browser, type Page } from '@playwright/test'
import { apiAs, loginAs, type ApiClient } from './support'

/**
 * F14 (K3): a 현업 reads where their 요구사항 is and who has it, on 내 할 일 and on its detail, and a 확인 they take back
 * reaches the BA who asked for it. In a 업무 of its own; with SHOTS_DIR set, each screen is kept there at 1440 px.
 */
test.describe.configure({ mode: 'serial' })
test.use({ viewport: { width: 1440, height: 900 } })

const t = Date.now()
let admin: ApiClient
let ba1: ApiClient
let biz1: ApiClient
let projectId: number
let bizId: number
const before = new Map<number, number[]>()

const shot = (page: Page, name: string) =>
  page.screenshot({ path: process.env.SHOTS_DIR ? `${process.env.SHOTS_DIR}/${name}.png` : test.info().outputPath(`${name}.png`) })

const me = async (api: ApiClient) => (await api.get('/api/auth/me')) as { id: number; displayName: string }

test.beforeAll(async () => {
  admin = await apiAs('admin')
  ba1 = await apiAs('ba1')
  biz1 = await apiAs('biz1')
  projectId = ((await ba1.get('/api/projects')) as { id: number }[])[0].id
  bizId = ((await admin.post(`/api/admin/projects/${projectId}/biz`, { code: `K${t}`, name: `진행 ${t}` })) as { id: number }).id
  const byUser = (await admin.get(`/api/admin/projects/${projectId}/user-biz`)) as Record<string, number[]>
  for (const api of [ba1, biz1]) {
    const { id } = await me(api)
    before.set(id, byUser[String(id)] ?? [])
    await admin.put(`/api/admin/users/${id}/biz`, { bizIds: [...before.get(id)!, bizId] })
  }
})

test.afterAll(async () => {
  for (const [id, bizIds] of before) await admin.put(`/api/admin/users/${id}/biz`, { bizIds })
})

async function signedIn(browser: Browser, login: string): Promise<Page> {
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage()
  await loginAs(page, login)
  return page
}

const batch = (api: ApiClient, b: unknown) =>
  api.post(`/api/projects/${projectId}/batch`, b) as Promise<{ createdIds: number[]; rejected: unknown[] }>

/** The row of 내 요구사항 진행 that names the 요구사항, past 모두 보기 when it is not in the first ten. */
async function rowOnHome(page: Page, name: string) {
  await page.goto('/')
  const mine = page.getByRole('main').getByRole('region', { name: '내 요구사항 진행' })
  await expect(mine).toBeVisible()
  const more = mine.getByRole('button', { name: /^모두 보기/ })
  if (await more.count()) await more.click()
  return mine.getByRole('listitem').filter({ hasText: name })
}

test('a 현업 submits, reads the 진행 줄 on 내 할 일 and the detail as the BA works, confirms one and takes it back; the BA is told', async ({ browser }) => {
  const bizName = `마감 알림 ${t}`
  const { id: bizUser, displayName: bizShown } = await me(biz1)
  const { displayName: baShown } = await me(ba1)
  const req = (await batch(biz1, { creates: [{ type: 'BIZ_REQ', values: { biz: bizId, name: bizName, 'fields.content': '마감 하루 전에 알려 주세요.' } }] }))
    .createdIds[0]

  // the 현업 submits it from its detail; the 진행 줄 says it waits for a BA
  const page = await signedIn(browser, 'biz1')
  await page.goto(`/items/${req}`)
  const strip = page.getByRole('region', { name: '진행', exact: true })
  await expect(strip.getByRole('group', { name: '진행 줄' })).toHaveText('아직 제출하지 않았습니다.')
  await strip.getByRole('button', { name: '제출', exact: true }).click()
  await expect(strip.getByLabel('상태')).toHaveText('제출')
  await expect(strip.getByRole('group', { name: '진행 줄' })).toHaveText(/^\d+\/\d+ 제출\. BA가 분석을 시작하기를 기다립니다\.$/)

  // ba1 starts its 분석 and makes two BA 요구사항 from it, asking the 현업 to confirm one
  await ba1.post(`/api/items/${req}/flow`, { action: 'START_ANALYSIS', seenStatus: null })
  const [asked, writing] = (await batch(ba1, {
    creates: [
      { type: 'BA_REQ', values: { biz: bizId, name: `${bizName} 시각`, 'fields.content': '마감 D-1 09시에 알림' } },
      { type: 'BA_REQ', values: { biz: bizId, name: `${bizName} 받는 사람`, 'fields.content': '담당자와 팀장에게' } },
    ],
  })).createdIds
  for (const ba of [asked, writing]) await ba1.post('/api/links', { type: 'REFINES', fromId: req, toId: ba })
  await ba1.post(`/api/items/${asked}/flow`, { action: 'REQUEST_CONFIRM', seenStatus: null, text: '알림 시각을 봐 주세요', recipients: [bizUser] })
  const askedCode = ((await biz1.get(`/api/items/${asked}`)) as { code: string }).code

  // 내 할 일: the 요구사항 tops 내 요구사항 진행, its line naming the BA who has it and where the BA 요구사항 are
  const analysing = new RegExp(`^\\d+/\\d+ 제출\\. ${baShown}님이 \\d+/\\d+에 분석을 시작했습니다\\. BA 요구사항 2건 중 1건 확인 대기, 1건 작성중\\.$`)
  let row = await rowOnHome(page, bizName)
  await expect(row.getByRole('group', { name: '진행 줄' })).toHaveText(analysing)
  await expect(row.getByRole('link', { name: '작성 계속' })).toHaveCount(0)
  await row.scrollIntoViewIfNeeded()
  await shot(page, 'k3-home-progress')

  // the detail says the same at the top; the BA's name opens 댓글 with a comment that calls them
  await row.getByRole('link', { name: new RegExp(bizName) }).click()
  await expect(page).toHaveURL(new RegExp(`/items/${req}$`))
  const line = page.getByRole('region', { name: '진행', exact: true }).getByRole('group', { name: '진행 줄' })
  await expect(line).toHaveText(analysing)
  await shot(page, 'k3-detail-progress')
  await line.getByRole('button', { name: baShown }).click()
  await expect(page.getByRole('tab', { name: '댓글' })).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByRole('textbox', { name: '새 댓글' })).toHaveValue(new RegExp(`^@${baShown} `))
  await shot(page, 'k3-detail-ask-ba')

  // the 현업 confirms the one asked, and takes it back
  await page.goto(`/items/${asked}`)
  const baStrip = page.getByRole('region', { name: '진행', exact: true })
  await baStrip.getByRole('button', { name: '확인', exact: true }).click()
  await page.getByRole('dialog', { name: '확인할까요?' }).getByRole('button', { name: '확인', exact: true }).click()
  await expect(baStrip.getByLabel('상태')).toHaveText('확인완료')
  row = await rowOnHome(page, bizName)
  await expect(row.getByRole('group', { name: '진행 줄' })).toContainText('BA 요구사항 2건 중 1건 작성중, 1건 확인완료.')
  await page.goto(`/items/${asked}`)
  await baStrip.getByRole('button', { name: '확인 취소', exact: true }).click()
  await expect(baStrip.getByLabel('상태')).toHaveText('확인요청')
  row = await rowOnHome(page, bizName)
  await expect(row.getByRole('group', { name: '진행 줄' })).toHaveText(analysing)

  // the BA who asked is told in one alert who took back which 확인
  const baPage = await signedIn(browser, 'ba1')
  await baPage.goto('/')
  await baPage.locator('.bell').getByRole('button', { name: /^알림/ }).click()
  const notes = baPage.getByRole('dialog', { name: '알림' }).getByRole('listitem')
  await expect(notes.filter({ hasText: `${bizShown}님이 ${askedCode} 확인을 취소했습니다` })).toHaveCount(1)
  await shot(baPage, 'k3-ba-unconfirm-alert')
  await page.context().close()
  await baPage.context().close()
})
