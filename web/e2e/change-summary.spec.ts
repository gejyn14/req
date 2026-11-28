import path from 'node:path'
import { expect, test, type Browser, type Page } from '@playwright/test'
import { apiAs, loginAs, type ApiClient } from './support'

test.describe.configure({ mode: 'serial' })

let admin: ApiClient
let ba1: ApiClient
let projectId: number
let mgId: number
const t = Date.now()
const tableCode = `TD${t}`
const programCode = `PD${t}`
const programName = `주문 조회 프로그램 ${t}`
let tableId: number
let programId: number
let baReq: { id: number; code: string }

/** D1's pictures for the report go to D1_SHOTS when it is set; else beside the test's output. */
const shot = (name: string) => (process.env.D1_SHOTS ? path.join(process.env.D1_SHOTS, name) : test.info().outputPath(name))

async function created(type: string, values: Record<string, unknown>, parentId?: number): Promise<number> {
  const r = (await ba1.post(`/api/projects/${projectId}/batch`, { creates: [{ type, parentId, values: { biz: mgId, ...values } }] })) as {
    createdIds: number[]; rejected: unknown[]
  }
  expect(r.rejected).toEqual([])
  return r.createdIds[0]
}

async function person(browser: Browser, login: string): Promise<Page> {
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage()
  await loginAs(page, login)
  return page
}

test.beforeAll(async () => {
  admin = await apiAs('admin')
  ba1 = await apiAs('ba1')
  projectId = ((await ba1.get('/api/projects')) as { id: number }[])[0].id
  mgId = ((await ba1.get(`/api/projects/${projectId}/biz`)) as { id: number; code: string }[]).find((b) => b.code === 'MG')!.id
  tableId = await created('TABLE', { code: tableCode, name: `주문 ${t}`, origin: 'NEW' })
  for (let c = 0; c < 3; c++) await created('TABLE_COLUMN', { code: `C${c}`, name: `컬럼 ${c}`, 'fields.data_type': 'VARCHAR2' }, tableId)
  programId = await created('PROGRAM', { code: programCode, name: programName, owner: 'dev1' })
  // dev1's 연결 note from ba1 starts here: earlier specs' links to dev1's items are read
  await (await apiAs('dev1')).post(`/api/projects/${projectId}/notifications/read-all`)
  await ba1.post('/api/links', { type: 'USES', fromId: programId, toId: tableId, attrs: { crud: 'R' } })
  const ba = await created('BA_REQ', { name: `주문 조회 요구사항 ${t}`, 'fields.content': '주문을 조회한다' })
  baReq = { id: ba, code: ((await ba1.get(`/api/items/${ba}`)) as { code: string }).code }
})

test('a BA changes a 컬럼\'s 길이 and links a requirement to the 테이블; dev1 reads what changed in the bell, 내 할 일, the banner and the spec, asks from the spec card, and confirms', async ({ browser }) => {
  const d = await person(browser, 'dev1')
  // earlier specs' notes are read, so the bell shows this one first
  await d.goto('/')
  const column = ((await ba1.get(`/api/projects/${projectId}/items?type=TABLE_COLUMN&parent=${tableId}`)) as { items: { id: number; code: string }[] })
    .items.find((c) => c.code === 'C0')!
  expect((await ba1.post(`/api/projects/${projectId}/batch`, { edits: [{ itemId: column.id, field: 'fields.length', value: '20' }] }) as { rejected: unknown[] }).rejected)
    .toEqual([])
  await ba1.post('/api/links', { type: 'REQ_ITEM', fromId: baReq.id, toId: tableId, attrs: {} })
  // the link is a change of the 테이블, told to its 담당, and raises no 영향확인 of its own: the 프로그램's reason is the 길이 alone
  const said = 'C0 길이: 없음 → 20'
  const dev1 = await apiAs('dev1')
  await expect.poll(async () => JSON.stringify(await dev1.get(`/api/projects/${projectId}/notifications`)).includes(said), { timeout: 10_000 }).toBe(true)

  // the bell
  const bell = d.locator('.bell').getByRole('button', { name: /^알림/ })
  await expect(bell).toHaveAccessibleName(/읽지 않음/, { timeout: 5000 })
  await bell.click()
  const panel = d.getByRole('dialog', { name: '알림' })
  // the 영향확인 note says what the 컬럼 change did; the 프로그램's own note, from beforeAll's link, says what the link did
  await expect(panel.getByRole('listitem').filter({ hasText: `${tableCode}의 C0 길이가 바뀌었습니다. 내 항목 1개를 다시 보세요` })
    .filter({ hasText: said }).first()).toBeVisible()
  await expect(panel.getByRole('listitem').filter({ hasText: `${programCode} 사용 추가: ${tableCode}` })).toHaveCount(1)
  // 내 할 일 below the bell read again when the bell's count changed, with no reload of the page (D1)
  await expect(d.getByRole('group', { name: `${tableCode} 변경` }).locator('.rchanges')).toHaveText(said, { timeout: 1500 })
  await d.screenshot({ path: shot('l1-bell-home-1440.png') })
  await d.keyboard.press('Escape')

  // the banner of the program
  await d.goto(`/items/${programId}`)
  const why = d.getByRole('region', { name: '진행' }).getByRole('group', { name: '영향확인 필요' })
  await expect(why.getByRole('listitem')).toHaveText([new RegExp(`^김민준님이 \\d{2}-\\d{2} \\d{2}:\\d{2}에 ${tableCode}[을를] 바꿨습니다\\. ${said}$`)])

  // the spec: the root's reasons, the 목차, the folded table card; a question from the card
  await d.goto(`/items/${programId}/spec`)
  const root = d.getByRole('region', { name: `${programCode} ${programName}` })
  await expect(root.getByRole('list', { name: '영향확인 필요' }).getByRole('listitem')).toContainText(said)
  const toc = d.getByRole('navigation', { name: '목차' })
  await expect(toc.getByRole('link', { name: '테이블 1' })).toBeVisible()
  const tables = d.getByRole('region', { name: '테이블' })
  await expect(tables.getByRole('button', { name: `${tableCode} 펼치기` })).toBeVisible()
  await expect(tables.getByRole('table', { name: `${tableCode} 컬럼` })).toBeHidden()
  await d.screenshot({ path: shot('d1-spec-toc-1440.png') })
  await tables.getByRole('button', { name: `${tableCode} 펼치기` }).click()
  await expect(tables.getByRole('table', { name: `${tableCode} 컬럼` }).getByRole('row')).toHaveCount(4)

  await tables.getByRole('button', { name: `${tableCode} 질문` }).click()
  const ask = d.getByRole('dialog', { name: `${tableCode} 질문` })
  const question = `C0 길이 20은 바이트인가요? ${t}`
  await ask.getByRole('textbox', { name: '질문' }).fill(question)
  await ask.getByRole('button', { name: '질문 남기기' }).click()
  await expect(ask).toBeHidden()
  await expect(d.getByRole('status').filter({ hasText: '질문을 남겼습니다' })).toContainText(`${tableCode}에 질문을 남겼습니다`)
  expect(JSON.stringify(await admin.get(`/api/items/${tableId}/comments`))).toContain(question)
  // the card now says a question is open, and opens it, so the next reader does not ask again
  const open = tables.getByRole('link', { name: `${tableCode} 질문 1` })
  await expect(open).toHaveAttribute('href', `/items/${tableId}?tab=comments&open=_row`)
  // one open question: it opens that thread, ready for the answer (D1 concern 4)
  await open.click()
  await expect(d.getByRole('article', { name: /^댓글 스레드/ })).toHaveCount(1)
  await expect(d.getByRole('textbox', { name: '답글 입력' })).toBeFocused()
  await d.screenshot({ path: shot('l1-question-opens-thread-1440.png') })

  // confirms on the banner
  await d.goto(`/items/${programId}`)
  await why.getByRole('button', { name: '확인', exact: true }).click()
  await expect(d.getByRole('region', { name: '진행' })).toHaveCount(0)
  expect(((await admin.get(`/api/items/${programId}/impact-count`)) as { count: number }).count).toBe(0)
  await d.context().close()
})

test('같은 내용 모두 확인 clears dev1\'s 영향확인 of one change at once, after naming the items, and leaves another value; a link tells the 테이블\'s 담당 and flags nothing', async ({ browser }) => {
  const programs: number[] = []
  const codes: string[] = []
  for (let n = 1; n <= 3; n++) {
    const code = `TS${n}${t}`
    const table = await created('TABLE', { code, name: `같은 변경 ${n} ${t}`, origin: 'NEW' })
    const column = await created('TABLE_COLUMN', { code: 'C0', name: '컬럼 0', 'fields.data_type': 'VARCHAR2' }, table)
    const program = await created('PROGRAM', { code: `PS${n}${t}`, name: `같은 변경 프로그램 ${n} ${t}`, owner: 'dev1' })
    await ba1.post('/api/links', { type: 'USES', fromId: program, toId: table, attrs: { crud: 'R' } })
    // the same 길이 and 이름 on the first two, a name no other spec gives; the third's 길이 is another value (D1 concern 2)
    expect((await ba1.post(`/api/projects/${projectId}/batch`, {
      edits: [{ itemId: column, field: 'fields.length', value: n < 3 ? '30' : '40' }, { itemId: column, field: 'name', value: `주문 번호 ${t}` }],
    }) as { rejected: unknown[] }).rejected).toEqual([])
    programs.push(program)
    codes.push(code)
  }
  const flags = async (id: number) => ((await admin.get(`/api/items/${id}/impact-count`)) as { count: number }).count
  await expect.poll(async () => Promise.all(programs.map(flags)), { timeout: 10_000 }).toEqual([1, 1, 1])

  const d = await person(browser, 'dev1')
  await d.goto('/')
  const recheck = d.getByRole('region', { name: '영향확인 대기' })
  await recheck.getByRole('group', { name: `${codes[0]} 변경` }).getByRole('button', { name: `${codes[0]} 같은 내용 모두 확인` }).click()
  const dialog = d.getByRole('alertdialog', { name: '같은 내용 모두 확인' })
  await expect(dialog).toContainText('같은 내용의 변경 2건을 모두 확인합니다. 내 항목 2개의 영향확인이 사라집니다.')
  await expect(dialog.getByRole('list', { name: '영향확인이 사라질 내 항목' }).getByRole('listitem')).toHaveText([`PS1${t}`, `PS2${t}`])
  await d.screenshot({ path: shot('l1-same-content-1440.png') })
  await dialog.getByRole('button', { name: '모두 확인' }).click()
  await expect(dialog).toBeHidden()
  for (const code of codes.slice(0, 2)) await expect(recheck.getByRole('group', { name: `${code} 변경` })).toHaveCount(0)
  await expect(recheck.getByRole('group', { name: `${codes[2]} 변경` }), 'a 길이 of 40 is another change').toHaveCount(1)
  expect(await Promise.all(programs.map(flags))).toEqual([0, 0, 1])

  const owned = await created('TABLE', { code: `TL${t}`, name: `연결 받는 테이블 ${t}`, origin: 'NEW', owner: 'dev1' })
  await ba1.post('/api/links', { type: 'REQ_ITEM', fromId: baReq.id, toId: owned, attrs: {} })
  const dev1 = await apiAs('dev1')
  type Note = { kind: string; item: { code: string } | null; changes: string | null }
  const note = async () => ((await dev1.get(`/api/projects/${projectId}/notifications`)) as { items: Note[] }).items.find((x) => x.item?.code === `TL${t}`)
  await expect.poll(async () => (await note())?.changes ?? null, { timeout: 10_000 }).toContain(`TL${t} 관련 요구사항 추가: ${baReq.code}`)
  expect((await note())!.kind).toBe('LINKED')
  expect(await flags(owned)).toBe(0)
  await d.context().close()
})

test('a 화면\'s 개발 명세 draws the 화면 그림 its 문서 holds', async ({ browser }) => {
  const r = (await ba1.post(`/api/projects/${projectId}/batch`, { creates: [{ type: 'SCREEN', values: { name: `주문 등록 화면 ${t}`, biz: mgId } }] })) as {
    createdIds: number[]
  }
  const screen = { id: r.createdIds[0], code: '' }
  screen.code = ((await ba1.get(`/api/items/${screen.id}`)) as { code: string }).code
  const a = await person(browser, 'ba1')
  await a.goto(`/items/${screen.id}?tab=drawing`)
  const region = a.getByRole('region', { name: '화면 그림' })
  await expect(a.locator('.drawtab .docstatus')).toHaveText('저장됨')
  const palette = a.getByRole('complementary', { name: '그림 요소' })
  await palette.getByRole('button', { name: '입력칸', exact: true }).dragTo(region, { targetPosition: { x: 60, y: 60 } })
  await palette.getByRole('button', { name: '버튼', exact: true }).dragTo(region, { targetPosition: { x: 60, y: 140 } })
  await expect(region.locator('.react-flow__node')).toHaveCount(2)
  await expect(a.locator('.drawtab .docstatus')).toHaveText('저장됨')
  await a.getByRole('tab', { name: '문서' }).click()
  const body = a.getByRole('textbox', { name: '문서' })
  await body.click()
  await a.keyboard.type('주문을 등록하는 화면입니다.')
  await a.getByRole('button', { name: '화면 그림 넣기' }).click()
  await expect(body.locator('[data-type="screenDrawing"] .dwat')).toHaveCount(2)
  await expect(a.locator('.docstatus')).toHaveText('저장됨')
  // the server asks an open editor for the readable copy a few seconds after the last edit; closing first loses it
  await expect.poll(async () => JSON.stringify(((await ba1.get(`/api/items/${screen.id}/spec`)) as { documents: Record<number, unknown> }).documents[screen.id] ?? null),
    { timeout: 15_000 }).toContain('screenDrawing')
  await a.context().close()

  const d = await person(browser, 'dev1')
  await d.goto(`/items/${screen.id}/spec`)
  const root = d.getByRole('region', { name: new RegExp(`^${screen.code} `) })
  await expect(root.getByText(`${screen.code} 화면 그림 · 요소 2개`)).toBeVisible()
  await expect(root.getByText('화면 그림은 화면의 그림 탭에서 봅니다.')).toHaveCount(0)
  const toc = d.getByRole('navigation', { name: '목차' })
  await expect(toc.getByRole('link')).toHaveText([screen.code, '문서', '그림'])
  await toc.getByRole('link', { name: '그림' }).click()
  await expect(root.getByText(`${screen.code} 화면 그림 · 요소 2개`)).toBeInViewport()
  await d.screenshot({ path: shot('d1-spec-drawing-1440.png') })
  await d.context().close()
})

test('the ERD says 불러오는 중 until its first boxes are drawn', async ({ browser }) => {
  const d = await person(browser, 'dev1')
  let release: () => void = () => {}
  const held = new Promise<void>((done) => (release = done))
  await d.route('**/api/projects/*/diagrams/biz/*/payload*', async (route) => {
    await held
    await route.continue()
  })
  await d.route('**/api/diagrams/*', async (route) => {
    if (route.request().method() === 'GET') await held
    await route.continue()
  })
  await d.goto(`/erd/physical?biz=${mgId}`)
  await expect(d.getByText('불러오는 중…')).toBeVisible()
  await d.screenshot({ path: shot('d1-erd-loading-1440.png') })
  release()
  await expect(d.locator('.react-flow__node').first()).toBeVisible({ timeout: 10_000 })
  await expect(d.getByText('불러오는 중…')).toHaveCount(0)
  await d.context().close()
})
