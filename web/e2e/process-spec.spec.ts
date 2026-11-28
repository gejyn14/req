import { expect, test, type Browser, type Page } from '@playwright/test'
import { apiAs, loginAs, type ApiClient } from './support'

test.describe.configure({ mode: 'serial' })

let admin: ApiClient
let ba1: ApiClient
let projectId: number
/** An 업무 of this run, with ba1 and dev1 in it, so the filtered 추적표 shows this run's chain alone. */
let here: { id: number; name: string }
const before = new Map<number, number[]>()
const t = Date.now()
const word = `재고확인${t}`
const names = { ba: `주문 접수 개선 ${t}`, process: `주문 접수 처리 ${t}`, program: `접수 프로그램 ${t}` }
const codes = { ba: `REQ-B-P${t}`, program: `PGM-P${t}` }
const ids = { ba: 0, program: 0, process: 0 }
let processCode = ''

test.beforeAll(async () => {
  admin = await apiAs('admin')
  ba1 = await apiAs('ba1')
  projectId = ((await ba1.get('/api/projects')) as { id: number }[])[0].id
  here = (await admin.post(`/api/admin/projects/${projectId}/biz`, { code: `P${t}`, name: `프로세스 ${t}` })) as { id: number; name: string }
  const userBiz = (await admin.get(`/api/admin/projects/${projectId}/user-biz`)) as Record<string, number[]>
  for (const login of ['ba1', 'dev1']) {
    const id = ((await (await apiAs(login)).get('/api/auth/me')) as { id: number }).id
    before.set(id, userBiz[String(id)] ?? [])
    await admin.put(`/api/admin/users/${id}/biz`, { bizIds: [...before.get(id)!, here.id] })
  }
  const create = async (type: string, values: Record<string, unknown>) => {
    const r = (await ba1.post(`/api/projects/${projectId}/batch`, { creates: [{ type, values: { biz: here.id, ...values } }] })) as {
      createdIds: (number | null)[]; rejected: unknown[]
    }
    expect(r.rejected).toEqual([])
    return r.createdIds[0]!
  }
  ids.ba = await create('BA_REQ', { code: codes.ba, name: names.ba })
  ids.program = await create('PROGRAM', { code: codes.program, name: names.program, owner: 'dev1' })
})

test.afterAll(async () => {
  for (const [id, bizIds] of before) await admin.put(`/api/admin/users/${id}/biz`, { bizIds })
})

async function person(browser: Browser, login: string): Promise<Page> {
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage()
  await loginAs(page, login)
  return page
}

const detail = (page: Page) => page.getByRole('region', { name: '항목 상세' })

test('ba1 makes a 프로세스명세서 from a BA 요구사항\'s 연결 추가, types its document at once and links a 프로그램', async ({ browser }) => {
  const page = await person(browser, 'ba1')
  await page.goto(`/items/${ids.ba}`)
  await detail(page).getByRole('tab', { name: '연결' }).click()
  await detail(page).getByLabel('연결 종류').selectOption({ label: '산출물 (프로세스명세서)' })
  await detail(page).getByRole('combobox', { name: '연결할 항목' }).fill(names.process)
  await detail(page).getByRole('button', { name: '새 프로세스명세서' }).click()

  // It opens on its own page, on 문서, with the cursor in the empty document.
  await expect(page).not.toHaveURL(new RegExp(`/items/${ids.ba}$`))
  await expect(detail(page).locator('.dname')).toHaveText(names.process)
  ids.process = Number(new URL(page.url()).pathname.split('/').pop())
  processCode = (await detail(page).locator('.tcode').textContent())!
  expect(processCode).toMatch(/^PRC-/)
  await expect(detail(page).getByRole('tab', { name: '문서' })).toHaveAttribute('aria-selected', 'true')
  await expect(detail(page).getByRole('tab').first()).toHaveText('문서')
  const body = detail(page).getByRole('textbox', { name: '문서' })
  await expect(body).toBeFocused()
  await page.keyboard.type(`주문을 받으면 ${word} 단계를 거쳐 접수를 끝낸다.`)
  await expect(body).toContainText(word)
  await expect(page.locator('.docstatus')).toHaveText('저장됨')
  await page.screenshot({ path: test.info().outputPath('process-spec-document-1440.png') })

  // Its readable copy is stored (search finds it), so the change it made is behind us before the 프로그램 is linked.
  await expect.poll(async () => ((await ba1.get(`/api/projects/${projectId}/documents/search?q=${encodeURIComponent(word)}`)) as
    { item: { id: number } }[]).map((h) => h.item.id)).toEqual([ids.process])

  await detail(page).getByRole('tab', { name: '연결' }).click()
  await detail(page).getByLabel('연결 종류').selectOption({ label: '구현 프로그램 (프로그램)' })
  await detail(page).getByRole('combobox', { name: '연결할 항목' }).fill(codes.program)
  await detail(page).getByRole('listbox', { name: '찾은 항목' }).getByRole('option', { name: new RegExp(codes.program) }).click()
  await detail(page).getByRole('button', { name: '연결 추가' }).click()
  const links = detail(page).getByRole('list', { name: '이 항목의 연결' })
  await expect(links.getByRole('listitem').filter({ hasText: codes.program })).toContainText('구현 프로그램')
  await expect(links.getByRole('listitem').filter({ hasText: codes.ba })).toContainText('관련 요구사항')
})

test('from the 프로세스명세서 list, a name and Enter make one and open it on 문서, ready to type', async ({ browser }) => {
  const page = await person(browser, 'ba1')
  await page.goto(`/lists/PROCESS?biz=${here.id}`)
  await expect(page.locator('section.listpage[data-live="true"]')).toBeVisible()
  const name = `주문 취소 처리 ${t}`
  await page.getByRole('textbox', { name: '새 프로세스명세서 이름' }).fill(name)
  await page.getByRole('textbox', { name: '새 프로세스명세서 이름' }).press('Enter')

  const drawer = page.getByRole('region', { name: '항목 상세' })
  await expect(drawer.locator('.dname')).toHaveText(name)
  await expect(drawer.getByRole('tab', { name: '문서' })).toHaveAttribute('aria-selected', 'true')
  const body = drawer.getByRole('textbox', { name: '문서' })
  await expect(body).toBeFocused()
  await page.keyboard.type('취소 요청을 받아 접수를 되돌린다.')
  await expect(body).toContainText('취소 요청을 받아 접수를 되돌린다.')
  await expect(drawer.locator('.docstatus')).toHaveText('저장됨')
  await page.goBack()
  await expect(page.getByRole('grid', { name: '프로세스명세서' }).locator('[role=gridcell][data-col="name"]', { hasText: name })).toBeVisible()
})

test('the 추적표 shows BA 요구사항, 프로세스명세서 and 프로그램 as one chain', async ({ browser }) => {
  const page = await person(browser, 'ba1')
  await page.goto(`/trace-matrix?biz=${here.id}`)
  const matrix = page.getByRole('table', { name: '요구사항추적표' })
  await expect(matrix).toBeVisible()
  const heads = (await matrix.locator('thead tr').first().locator('th').allTextContents()).map((s) => s.trim())
  expect(heads.indexOf('프로세스명세서')).toBe(heads.indexOf('화면') + 1)
  expect(heads.indexOf('프로그램')).toBe(heads.indexOf('프로세스명세서') + 1)
  const rows = matrix.locator('tbody tr:not(.spacer)')
  await expect(rows).toHaveCount(1)
  const cells = rows.first().locator('td')
  // 추진 과제, 현업 (코드, 이름, 상태), BA (코드, 이름, 상태), 구현 진행, then 엔터티, 화면, 프로세스명세서, 프로그램
  await expect(cells.nth(4)).toHaveText(new RegExp(codes.ba))
  await expect(cells.nth(10)).toHaveText(new RegExp(processCode))
  await expect(cells.nth(11)).toHaveText(new RegExp(codes.program))
  await page.screenshot({ path: test.info().outputPath('trace-matrix-process-1440.png') })
})

test('dev1, who owns the 프로그램, gets 영향확인 once the 프로세스명세서\'s fields change, with it as the reason', async ({ browser }) => {
  const flags = async () => ((await admin.get(`/api/items/${ids.program}/impact-count`)) as { count: number }).count
  expect(await flags()).toBe(0)

  const d = await person(browser, 'dev1')
  await d.goto(`/items/${ids.program}`)
  await expect(detail(d).locator('.dname')).toHaveText(names.program)
  await expect(detail(d).getByRole('region', { name: '진행' })).toHaveCount(0)

  const b = await person(browser, 'ba1')
  await b.goto(`/items/${ids.process}`)
  await detail(b).getByRole('tab', { name: '정보' }).click()
  const summary = detail(b).getByLabel('개요', { exact: true })
  await summary.fill('접수부터 재고 확인까지')
  await summary.press('ControlOrMeta+Enter')
  await expect.poll(flags).toBe(1)

  const flow = detail(d).getByRole('region', { name: '진행' })
  await expect(flow).toBeVisible()
  await expect(flow.getByRole('group', { name: '영향확인 필요' }).getByRole('listitem')).toHaveText(new RegExp(`^김민준님이 \\d{2}-\\d{2} \\d{2}:\\d{2}에 ${processCode}[을를] 바꿨습니다\\. .+`))
})
