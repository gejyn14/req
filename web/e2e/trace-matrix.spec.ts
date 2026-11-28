import { expect, test, type Locator, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { inflateRawSync } from 'node:zlib'
import { apiAs, ensureTwoSystems, loginAs, type ApiClient } from './support'

test.describe.configure({ mode: 'serial' })

let admin: ApiClient
let projectId: number
/** Two 업무 made for this run, so a filtered 추적표 shows this run's items and nothing else. */
let here: { id: number; name: string }
let there: { id: number; name: string }
const t = Date.now()
const codes = {
  goal: `GOAL-${t}`, biz: `REQ-H-${t}`, ba: `REQ-B-${t}`, screen: `SCR-${t}`, program: `PGM-${t}`, test: `UT-${t}`,
  lone: `REQ-H-${t}-1`, elsewhere: `REQ-H-${t}-2`,
}
const ids: Record<keyof typeof codes, number> = {} as Record<keyof typeof codes, number>

/** The 추적표's columns, left to right: 추진 과제, 현업 and BA 요구사항 (코드, 이름, 상태 each), 구현 진행, the 산출물, 단위테스트. */
const COLUMN = { goal: 0, biz: 1, bizName: 2, ba: 4, baName: 5, build: 7, entity: 8, screen: 9, process: 10, program: 11, interface: 12, table: 13, test: 14 }

async function create(key: keyof typeof codes, type: string, name: string, biz: number): Promise<void> {
  const r = (await admin.post(`/api/projects/${projectId}/batch`, { creates: [{ type, values: { code: codes[key], name, biz } }] })) as {
    createdIds: (number | null)[]
    rejected: unknown[]
  }
  expect(r.rejected).toEqual([])
  ids[key] = r.createdIds[0]!
}

const link = (type: string, from: keyof typeof codes, to: keyof typeof codes) =>
  admin.post('/api/links', { type, fromId: ids[from], toId: ids[to] })

test.beforeAll(async () => {
  admin = await apiAs('admin')
  projectId = ((await (await apiAs('ba1')).get('/api/projects')) as { id: number }[])[0].id
  await ensureTwoSystems(projectId)
  const biz = (code: string, name: string) =>
    admin.post(`/api/admin/projects/${projectId}/biz`, { code, name }) as Promise<{ id: number; name: string }>
  here = await biz(`M${t}`, `추적 ${t}`)
  there = await biz(`N${t}`, `다른 추적 ${t}`)

  // GOAL → 현업 → BA → 화면 and 프로그램, 프로그램 → 단위테스트; a 현업 요구사항 with no BA 요구사항 in each 업무.
  await create('goal', 'GOAL', '추적 목표', here.id)
  await create('biz', 'BIZ_REQ', '추적 현업 요구사항', here.id)
  await create('ba', 'BA_REQ', '추적 BA 요구사항', here.id)
  await create('screen', 'SCREEN', '추적 화면', here.id)
  await create('program', 'PROGRAM', '추적 프로그램', here.id)
  await create('test', 'UNIT_TEST', '추적 단위테스트', here.id)
  await create('lone', 'BIZ_REQ', '외톨이 현업 요구사항', here.id)
  await create('elsewhere', 'BIZ_REQ', '다른 업무의 현업 요구사항', there.id)
  await link('GOAL_REQ', 'goal', 'biz')
  await link('REFINES', 'biz', 'ba')
  await link('REQ_ITEM', 'ba', 'screen')
  await link('REQ_ITEM', 'ba', 'program')
  await link('TESTS', 'program', 'test')
})

async function openMatrix(page: Page, query: string): Promise<Locator> {
  await loginAs(page, 'admin')
  await page.goto(`/trace-matrix${query}`)
  const matrix = page.getByRole('table', { name: '요구사항추적표' })
  await expect(matrix).toBeVisible()
  return matrix
}

const bodyRows = (table: Locator) => table.locator('tbody tr:not(.spacer)')

test('a traced chain is one row with each item in its column, and a code opens its item', async ({ page }) => {
  const matrix = await openMatrix(page, `?biz=${here.id}`)
  await expect(page.getByRole('search', { name: '요구사항추적표 필터' }).getByLabel('업무')).toHaveValue(String(here.id))
  const row = bodyRows(matrix).filter({ hasText: codes.ba })
  await expect(row).toHaveCount(1)
  const cell = (column: keyof typeof COLUMN) => row.locator('td').nth(COLUMN[column])
  await expect(cell('goal')).toHaveText(new RegExp(codes.goal))
  await expect(cell('biz')).toHaveText(new RegExp(codes.biz))
  await expect(cell('bizName')).toHaveText('추적 현업 요구사항')
  await expect(cell('ba')).toHaveText(new RegExp(codes.ba))
  await expect(cell('build')).toHaveText('0/2') // its 화면 and 프로그램, neither 작성완료
  await expect(cell('screen')).toHaveText(new RegExp(codes.screen))
  await expect(cell('program')).toHaveText(new RegExp(codes.program))
  await expect(cell('test')).toHaveText(new RegExp(codes.test))
  for (const empty of ['entity', 'process', 'interface', 'table'] as const) await expect(cell(empty)).toHaveText('')
  await expect(cell('screen').getByRole('link', { name: `${codes.screen} 연결 보기` })).toHaveAttribute('href', `/items/${ids.screen}/trace`)

  await cell('program').getByRole('link', { name: codes.program, exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`/items/${ids.program}$`))
  await expect(page.getByRole('region', { name: '항목 상세' }).locator('.tcode')).toHaveText(codes.program)
})

test('a 현업 요구사항 no BA 요구사항 refines is listed under its gap, and the 업무 filter narrows rows and gaps', async ({ page }) => {
  const matrix = await openMatrix(page, `?biz=${here.id}`)
  // This 업무's rows: the chain, and the lone 현업 요구사항 on a row of its own.
  await expect(bodyRows(matrix)).toHaveCount(2)
  await expect(bodyRows(matrix).filter({ hasText: codes.lone })).toHaveCount(1)
  await expect(bodyRows(matrix).filter({ hasText: codes.elsewhere })).toHaveCount(0)

  await page.getByRole('tab', { name: /누락 점검/ }).click()
  const kinds = page.getByRole('tablist', { name: '누락 종류' })
  await kinds.getByRole('tab', { name: /BA 요구사항 없는 현업 요구사항/ }).click()
  await expect(kinds.getByRole('tab', { name: /BA 요구사항 없는 현업 요구사항/ })).toHaveText('BA 요구사항 없는 현업 요구사항 1')
  const gap = page.getByRole('table', { name: 'BA 요구사항 없는 현업 요구사항' })
  await expect(bodyRows(gap)).toHaveCount(1)
  await expect(bodyRows(gap).first()).toContainText(codes.lone)
  await expect(bodyRows(gap).first()).toContainText(here.name)

  await page.getByRole('search', { name: '요구사항추적표 필터' }).getByLabel('업무').selectOption(String(there.id))
  await expect(page).toHaveURL(new RegExp(`biz=${there.id}`))
  await expect(bodyRows(gap)).toHaveCount(1)
  await expect(bodyRows(gap).first()).toContainText(codes.elsewhere)
  await page.getByRole('tab', { name: /^요구사항추적표/ }).click()
  await expect(bodyRows(matrix)).toHaveCount(1)
  await expect(bodyRows(matrix).first()).toContainText(codes.elsewhere)
})

test('at 1600 px a row reaches its 단위테스트 with 추진 과제 and both requirements still in view', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 })
  const matrix = await openMatrix(page, `?biz=${here.id}`)
  const box = page.locator('.matrixbox')
  expect(await box.evaluate((el) => el.scrollWidth > el.clientWidth), 'the matrix is wider than the screen').toBe(true)

  await box.evaluate((el) => {
    el.scrollLeft = el.scrollWidth
  })
  const row = bodyRows(matrix).filter({ hasText: codes.ba })
  for (const column of ['goal', 'biz', 'bizName', 'ba', 'baName', 'test'] as const) {
    const onTop = await row.locator('td').nth(COLUMN[column]).evaluate((td) => {
      const r = td.getBoundingClientRect()
      return td.contains(document.elementFromPoint(r.left + Math.min(r.width / 2, 20), r.top + 10))
    })
    expect(onTop, `${column} is in view and on top`).toBe(true)
  }
  await expect(row.locator('td').nth(COLUMN.test).getByRole('link', { name: codes.test, exact: true })).toBeInViewport()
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

/** A sheet's rows in order, each as its cells' text by column letter. */
function rowsOf(sheet: string): Record<string, string>[] {
  return [...sheet.matchAll(/<row r="\d+"[^>]*>(.*?)<\/row>/g)].map(([, cells]) => Object.fromEntries(
    [...cells.matchAll(/<c r="([A-Z]+)\d+"[^>]*>(?:<is><t[^>]*>(.*?)<\/t><\/is>)?<\/c>/g)].map(([, col, text]) => [col, xmlText(text ?? '')]),
  ))
}

test('엑셀 내보내기 downloads the filtered matrix: its rows, then a sheet per gap kind', async ({ page }) => {
  const matrix = await openMatrix(page, `?biz=${here.id}`)
  await expect(bodyRows(matrix)).toHaveCount(2)

  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: '엑셀 내보내기' }).click()
  const file = await download
  expect(file.suggestedFilename()).toMatch(/_요구사항추적표_\d{8}\.xlsx$/)

  const parts = unzip(readFileSync((await file.path())!))
  const sheets = [...parts.get('xl/workbook.xml')!.matchAll(/<sheet name="([^"]*)"/g)].map(([, name]) => xmlText(name))
  expect(sheets).toEqual(['요구사항추적표', 'BA 요구사항 없는 현업 요구사항', '산출물 없는 BA 요구사항', '산출물 없는 IT 요건', '해당 없음 (IT 요건)',
    '요구사항 없는 신규 항목', '해당 없음', '단위테스트 없는 변경·신규 항목', '필수 칸 빈 항목', '영향확인 필요'])

  const rows = rowsOf(parts.get('xl/worksheets/sheet1.xml')!)
  expect(rows[0].A).toMatch(new RegExp(`^요구사항추적표 · \\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2} 기준 · 업무: ${here.name} · 현행 시스템: 전체 · 구분: 전체$`))
  expect(rows.slice(3).map((r) => r.B)).toEqual([codes.biz, codes.lone])
  expect(rows[3]).toMatchObject({
    A: codes.goal, B: codes.biz, C: '추적 현업 요구사항', E: codes.ba, F: '추적 BA 요구사항',
    I: `${codes.screen} (변경)`, K: `${codes.program} (변경)`, N: `${codes.test} (현행)`,
  })
  const withoutBa = rowsOf(parts.get('xl/worksheets/sheet2.xml')!).slice(2)
  expect(withoutBa.map((r) => r.B)).toEqual([codes.lone])
})
