import { expect, test, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { inflateRawSync } from 'node:zlib'
import { apiAs, BASE_URL, loginAs, type ApiClient, filterMenu } from './support'

test.describe.configure({ mode: 'serial' })

let admin: ApiClient
let projectId: number
/** Two 업무 made for this run, so a filtered 현황 counts this run's items and nothing else. */
let here: { id: number; name: string }
let there: { id: number; name: string }
const t = Date.now()
const codes = { h1: `REQ-H-${t}-1`, h2: `REQ-H-${t}-2`, h3: `REQ-H-${t}-3`, screen: `SCR-${t}-1`, done: `SCR-${t}-2`, away: `SCR-${t}-3` }
const ids: Record<keyof typeof codes, number> = {} as Record<keyof typeof codes, number>

/** This week's Monday in Asia/Seoul, as the reports name a week. */
function thisMonday(): string {
  const d = new Date(`${new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(new Date())}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7))
  return d.toISOString().slice(0, 10)
}

async function create(key: keyof typeof codes, type: string, name: string, biz: number, fields: Record<string, string> = {}): Promise<void> {
  const values = { code: codes[key], name, biz, ...fields }
  const r = (await admin.post(`/api/projects/${projectId}/batch`, { creates: [{ type, values }] })) as {
    createdIds: (number | null)[]
    rejected: unknown[]
  }
  expect(r.rejected).toEqual([])
  ids[key] = r.createdIds[0]!
}

test.beforeAll(async () => {
  admin = await apiAs('admin')
  projectId = ((await (await apiAs('ba1')).get('/api/projects')) as { id: number }[])[0].id
  const biz = (code: string, name: string) =>
    admin.post(`/api/admin/projects/${projectId}/biz`, { code, name }) as Promise<{ id: number; name: string }>
  here = await biz(`V${t}`, `현황 ${t}`)
  there = await biz(`W${t}`, `다른 현황 ${t}`)
  await create('h1', 'BIZ_REQ', '현황 제출한 요구사항', here.id, { 'fields.content': '한도를 늘린다' })
  await create('h2', 'BIZ_REQ', '현황 작성중 요구사항', here.id)
  await create('screen', 'SCREEN', '현황 화면', here.id)
  await create('done', 'SCREEN', '현황 다 쓴 화면', here.id, { 'fields.screen_type': '조회', 'fields.content': '한도를 조회한다' })
  await create('away', 'SCREEN', '다른 업무의 화면', there.id)
  await create('h3', 'BIZ_REQ', '다른 업무의 요구사항', there.id)
  await admin.post(`/api/items/${ids.h1}/flow`, { action: 'SUBMIT', seenStatus: null })
})

async function openStatus(page: Page): Promise<void> {
  await loginAs(page, 'ba1')
  await page.getByRole('navigation', { name: '목록' }).getByRole('link', { name: '현황', exact: true }).click()
  await expect(page.getByRole('table', { name: '현업 요구사항' })).toBeVisible()
  await page.getByRole('toolbar', { name: '업무' }).getByRole('button', { name: here.name, exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`/status\\?biz=${here.id}$`))
  await expect(page.getByRole('table', { name: '현업 요구사항' }).getByRole('rowheader')).toHaveText([here.name, '합계'])
}

test('ba1 filters the 현황 to one 업무, and a status count opens the list of just those rows', async ({ page }) => {
  await openStatus(page)
  await expect(page.getByRole('link', { name: `${here.name} 현업 요구사항 작성중 1` })).toBeVisible()
  await page.getByRole('link', { name: `${here.name} 현업 요구사항 제출 1` }).click()
  await expect(page).toHaveURL(new RegExp(`/lists/BIZ_REQ\\?status=%EC%A0%9C%EC%B6%9C&biz=${here.id}$`))
  const grid = page.getByRole('grid', { name: '현업 요구사항' })
  await expect(grid.locator('[role=gridcell][data-col="code"]', { hasText: codes.h1 })).toBeVisible()
  await expect(page.getByLabel('건수')).toContainText(/ 1건 \(전체 /)
  await expect(page.getByRole('button', { name: `업무 ${here.name} 조건 지우기` })).toBeVisible()
  await expect(await filterMenu(page, '내 요청')).toHaveAttribute('aria-checked', 'false')
  await page.keyboard.press('Escape')

  // A 업무 picked in the top bar takes over from the link's; a link opened later still opens its own.
  const link = page.url()
  await page.getByRole('banner').getByLabel('업무').selectOption(String(there.id))
  await expect(page).toHaveURL(/\/lists\/BIZ_REQ\?status=%EC%A0%9C%EC%B6%9C$/)
  await expect(grid.locator('[role=gridcell][data-col="code"]', { hasText: codes.h1 })).toHaveCount(0)
  await page.goto(link)
  await expect(grid.locator('[role=gridcell][data-col="code"]', { hasText: codes.h1 })).toBeVisible()
  await expect(page.getByRole('button', { name: `업무 ${here.name} 조건 지우기` })).toBeVisible()
})

test('a 누락 점검 count opens the list of that gap in that 업무', async ({ page }) => {
  await openStatus(page)
  await page.getByRole('group', { name: '누락 점검 목록' }).getByRole('button', { name: /^필수 칸 빈 항목 / }).click()
  await page.getByRole('link', { name: `${here.name} 필수 칸 빈 항목 화면 1` }).click()
  await expect(page).toHaveURL(new RegExp(`/lists/SCREEN\\?biz=${here.id}&gap=UNDOCUMENTED$`))
  const grid = page.getByRole('grid', { name: '화면' })
  await expect(grid.locator('[role=gridcell][data-col="code"]', { hasText: codes.screen })).toBeVisible()
  // The 화면 of this run: one undocumented here, one documented here, one undocumented in the other 업무.
  await expect(page.getByLabel('건수')).toContainText(/ 1건 \(전체 /)
  await expect(grid.locator('[role=gridcell][data-col="code"]', { hasText: codes.done })).toHaveCount(0)
  await expect(grid.locator('[role=gridcell][data-col="code"]', { hasText: codes.away })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '필수 칸 빈 항목 조건 지우기' })).toBeVisible()
})

test("ba1 reads this week's 주간 보고 for the 업무 and downloads it as one workbook", async ({ page }) => {
  await loginAs(page, 'ba1')
  await page.goto(`/status/weekly?week=${thisMonday()}&biz=${here.id}`)
  const counts = page.getByRole('table', { name: '주간 변경' })
  await expect(counts.getByRole('link', { name: `${here.name} 새 현업 요구사항 2` })).toBeVisible()
  await expect(counts.getByRole('link', { name: `${here.name} 제출 1` })).toBeVisible()
  const changes = page.getByRole('region', { name: `${here.name} 변경` })
  await expect(changes.getByRole('table', { name: `${here.name} 제출` }).getByRole('link', { name: codes.h1 })).toBeVisible()
  await expect(page.getByText(codes.h3)).toHaveCount(0)

  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: '엑셀 내보내기' }).click()
  const file = await download
  expect(file.suggestedFilename()).toMatch(/_주간보고_\d{8}\.xlsx$/)
  const parts = unzip(readFileSync((await file.path())!))
  const sheets = [...parts.get('xl/workbook.xml')!.matchAll(/<sheet name="([^"]*)"/g)].map(([, name]) => xmlText(name))
  expect(sheets).toEqual(['요약', here.name, '확인요청 대기', '영향확인 대기'])
  const summary = rowsOf(parts.get('xl/worksheets/sheet1.xml')!)
  expect(summary[1]).toMatchObject({ A: '업무', B: '새 현업 요구사항', D: '제출' })
  expect(summary[2]).toMatchObject({ A: here.name, B: '2', D: '1' })
  expect(summary[3]).toMatchObject({ A: '합계', B: '2', D: '1' })
  const mine = rowsOf(parts.get('xl/worksheets/sheet2.xml')!).slice(2)
  expect(mine.map((r) => [r.A, r.B])).toEqual([['새 현업 요구사항', codes.h2], ['새 현업 요구사항', codes.h1], ['제출', codes.h1]])
})

test("the PM's Monday: 업무 7's 화면 완료율, its 미완료 rows with the empty cells marked, and the 현황 and the week as workbooks", async ({ page, context }) => {
  const seven = (await admin.post(`/api/admin/projects/${projectId}/biz`, { code: `M${t}`, name: `업무7 ${t}` })) as { id: number; name: string }
  const screen = (n: number, name: string, fields: Record<string, string>) =>
    ({ type: 'SCREEN', values: { code: `SCR-${t}-7${n}`, name, biz: seven.id, ...fields } })
  const made = (await admin.post(`/api/projects/${projectId}/batch`, { creates: [
    screen(1, '월요 다 쓴 화면', { 'fields.screen_type': '조회', 'fields.content': '한도를 조회한다' }),
    screen(2, '월요 내용 없는 화면', { 'fields.screen_type': '등록' }),
    screen(3, '월요 새 화면', { origin: 'NEW' }),
    { type: 'BIZ_REQ', values: { code: `REQ-${t}-7`, name: '월요 요구사항', biz: seven.id } },
  ] })) as { rejected: unknown[] }
  expect(made.rejected).toEqual([])
  const shots = process.env.STATUS_SHOTS
  await page.setViewportSize({ width: 1440, height: 1100 })

  // 조회 opens the 현황, picks 업무 7 and 화면, and reads its 완료율 and how it is counted.
  await loginAs(page, 'viewer1')
  await page.getByRole('navigation', { name: '목록' }).getByRole('link', { name: '현황', exact: true }).click()
  await page.getByRole('toolbar', { name: '업무' }).getByRole('button', { name: seven.name, exact: true }).click()
  await page.getByRole('group', { name: '문서화 산출물 종류' }).getByRole('button', { name: '화면 33%', exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`/status\\?biz=${seven.id}&doc=SCREEN$`))
  const doc = page.getByRole('table', { name: '화면 문서화' })
  await expect(doc.getByLabel(`${seven.name} 화면 완료율`)).toHaveText('33%')
  await expect(doc.getByRole('link', { name: `${seven.name} 화면 신규 1` })).toBeVisible()
  await expect(doc.getByRole('link', { name: `${seven.name} 화면 현행 2` })).toBeVisible()
  await expect(page.getByText(/필수 칸\(화면유형, 화면 내용\) 중 하나라도 빈 항목이 미완료입니다\./)).toBeVisible()
  await expect(page.getByText(/확인율 = 확인완료 ÷ \(확인요청 \+ 확인완료 \+ 보완요청\)/)).toBeVisible()
  await expect(page.getByLabel('기록 시작')).toHaveText(/^기록 시작: \d{4}-\d{2}-\d{2}$/)
  if (shots) await page.screenshot({ path: join(shots, 'monday-status-1440.png'), fullPage: true })

  // Its 미완료 count opens those rows: the cells to fill come first, and the empty ones are marked though 조회 cannot edit.
  await doc.getByRole('link', { name: `${seven.name} 화면 미완료 2` }).click()
  await expect(page).toHaveURL(new RegExp(`/lists/SCREEN\\?biz=${seven.id}&gap=UNDOCUMENTED$`))
  const grid = page.getByRole('grid', { name: '화면' })
  await expect(page.getByLabel('건수')).toContainText(/ 2건 \(전체 [\d,]+건\)$/)
  const order = await page.locator('.ghead [role=columnheader]').evaluateAll((hs) => hs.map((h) => h.getAttribute('data-col')))
  expect(order.slice(0, 5)).toEqual(['rowNum', 'code', 'name', 'fields.screen_type', 'fields.content'])
  const cell = async (n: number, col: string) => {
    const r = await grid.locator('[role=gridcell][data-col="code"]', { hasText: `SCR-${t}-7${n}` }).getAttribute('data-r')
    return grid.locator(`[role=gridcell][data-r="${r}"][data-col="${col}"]`)
  }
  await expect(await cell(2, 'fields.content')).toHaveClass(/\bmissing\b/)
  await expect(await cell(2, 'fields.screen_type')).not.toHaveClass(/\bmissing\b/)
  await expect(await cell(3, 'fields.screen_type')).toHaveClass(/\bmissing\b/)
  await expect(await cell(3, 'fields.content')).toHaveClass(/\bmissing\b/)
  await expect(await cell(3, 'fields.content')).toHaveClass(/\bro\b/)
  if (shots) await page.screenshot({ path: join(shots, 'monday-undocumented-list-1440.png') })

  // 링크 복사 hands the same rows to a 팀장.
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE_URL })
  await page.getByRole('button', { name: '링크 복사' }).click()
  await expect(page.getByRole('status').filter({ hasText: '복사했습니다.' })).toBeVisible()
  if (shots) await page.screenshot({ path: join(shots, 'monday-copy-link-1440.png'), clip: { x: 0, y: 0, width: 1440, height: 160 } })
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(page.url())

  // The 현황 as a workbook: a sheet per table, numbers only, the conditions on top.
  await page.goBack()
  await expect(page.getByRole('table', { name: '화면 문서화' })).toBeVisible()
  let download = page.waitForEvent('download')
  await page.getByRole('button', { name: '엑셀 내보내기' }).click()
  let file = await download
  expect(file.suggestedFilename()).toMatch(/_현황_\d{8}\.xlsx$/)
  let parts = unzip(readFileSync((await file.path())!))
  expect([...parts.get('xl/workbook.xml')!.matchAll(/<sheet name="([^"]*)"/g)].map(([, name]) => xmlText(name)))
    .toEqual(['현업 요구사항', 'BA 요구사항', 'IT 요건', '문서화', '누락 점검', '주별 추이'])
  const docs = rowsOf(parts.get('xl/worksheets/sheet4.xml')!)
  expect(docs[0].A).toMatch(new RegExp(`^현황 · 업무 ${seven.name} · .* 기준$`))
  expect(docs[1]).toMatchObject({ A: '업무', B: '화면' })
  expect(docs[2]).toMatchObject({ B: '전체', C: '미완료', D: '완료율', E: '신규', F: '변경', G: '현행' })
  expect(docs[3]).toMatchObject({ A: seven.name, B: '3', C: '2', E: '1', F: '0', G: '2' })
  expect(Number(docs[3].D)).toBeCloseTo(1 / 3)

  // The week's workbook counts the same 업무, and its 요약 holds the 현황's tables.
  await page.goto(`/status/weekly?week=${thisMonday()}&biz=${seven.id}`)
  download = page.waitForEvent('download')
  await page.getByRole('button', { name: '엑셀 내보내기' }).click()
  file = await download
  parts = unzip(readFileSync((await file.path())!))
  expect([...parts.get('xl/workbook.xml')!.matchAll(/<sheet name="([^"]*)"/g)].map(([, name]) => xmlText(name)))
    .toEqual(['요약', seven.name, '확인요청 대기', '영향확인 대기'])
  const summary = rowsOf(parts.get('xl/worksheets/sheet1.xml')!)
  expect(summary[2]).toMatchObject({ A: seven.name, B: '1' })
  const firsts = summary.map((r) => r.A ?? '')
  expect(firsts.some((a) => a.startsWith('현황 · '))).toBe(true)
  expect(firsts).toEqual(expect.arrayContaining(['현업 요구사항', 'BA 요구사항', '문서화', '누락 점검', '주별 추이']))
  expect(summary[firsts.indexOf('문서화') + 3]).toMatchObject({ A: seven.name, B: '3', C: '2' })
})

test('screenshots of the 현황 and the 주간 보고', async ({ page }) => {
  const dir = process.env.STATUS_SHOTS
  test.skip(!dir, 'STATUS_SHOTS names the folder')
  await loginAs(page, 'ba1')
  for (const width of [1440, 1280]) {
    await page.setViewportSize({ width, height: 2000 })
    await page.goto('/status')
    await expect(page.getByRole('list', { name: '주별 추이' })).toBeVisible()
    await page.screenshot({ path: join(dir!, `status-${width}.png`), fullPage: true })
    await page.goto(`/status/weekly?week=${thisMonday()}`)
    await expect(page.getByRole('table', { name: '주간 변경' })).toBeVisible()
    await page.screenshot({ path: join(dir!, `weekly-${width}.png`), fullPage: true })
  }
  await loginAs(page, 'admin')
  await page.setViewportSize({ width: 1440, height: 1600 })
  await page.goto('/admin/usage')
  await expect(page.getByRole('table', { name: '업무별 접속' })).toBeVisible()
  await page.screenshot({ path: join(dir!, 'usage-1440.png'), fullPage: true })
})

/** The parts of a zip (an xlsx is one) as text, read through its central directory. */
function unzip(bytes: Buffer): Map<string, string> {
  const parts = new Map<string, string>()
  const end = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  let at = bytes.readUInt32LE(end + 16)
  for (let n = bytes.readUInt16LE(end + 10); n > 0; n--) {
    const nameLength = bytes.readUInt16LE(at + 28)
    const local = bytes.readUInt32LE(at + 42)
    const start = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28)
    const raw = bytes.subarray(start, start + bytes.readUInt32LE(at + 20))
    const name = bytes.toString('utf8', at + 46, at + 46 + nameLength)
    parts.set(name, (bytes.readUInt16LE(at + 10) === 8 ? inflateRawSync(raw) : raw).toString('utf8'))
    at += 46 + nameLength + bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32)
  }
  return parts
}

const xmlText = (s: string) => s
  .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
  .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number(dec)))
  .replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"').replaceAll('&apos;', "'").replaceAll('&amp;', '&')

/** A sheet's rows in order, each as its cells' text (inline strings and numbers) by column letter. */
function rowsOf(sheet: string): Record<string, string>[] {
  return [...sheet.matchAll(/<row r="\d+"[^>]*>(.*?)<\/row>/g)].map(([, cells]) => Object.fromEntries(
    [...cells.matchAll(/<c r="([A-Z]+)\d+"[^>]*>(?:<is><t[^>]*>(.*?)<\/t><\/is>|<v>(.*?)<\/v>)?<\/c>/g)]
      .map(([, col, text, value]) => [col, xmlText(text ?? value ?? '')]),
  ))
}
