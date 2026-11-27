import { existsSync, readFileSync } from 'node:fs'
import { expect, test, type Page } from '@playwright/test'
import { loginAs } from './support'

/**
 * The browser's part of the 누락 list on the 50,050-item project's 추적표, served from the file the server answered
 * (TraceMatrixTimingTest: before any 해당 없음; GapActionsTimingTest: after 2,450 linked and 2,450 해당 없음). Navigation
 * start to the list's first rows, and the time from a click to the count of what is chosen. The server's GET is timed by
 * those tests; the two add up to the page's time.
 */
const BEFORE = process.env.MATRIX_JSON ?? '../server/build/trace-matrix-50k.json'
const AFTER = process.env.MATRIX_AFTER_JSON ?? '../server/build/trace-matrix-50k-after.json'

async function serve(page: Page, file: string): Promise<void> {
  const body = readFileSync(file)
  await page.route('**/api/projects/*/trace-matrix', (route) => route.fulfill({ status: 200, contentType: 'application/json', body }))
}

/** Milliseconds from navigation start until the table has a drawn row. */
async function openList(page: Page, query: string, table: string): Promise<number> {
  await page.goto(`/trace-matrix?tab=gaps&gap=NEW_WITHOUT_REQ${query}`)
  const at = await page.waitForFunction(
    (name) => (document.querySelector(`table[aria-label="${name}"] tbody tr:not(.spacer)`) ? performance.now() : 0),
    table,
    { polling: 'raf', timeout: 30_000 },
  )
  return (await at.jsonValue()) as number
}

/** Milliseconds from the click to the count of what is chosen showing `is`, or anything but `not`. */
async function clickUntil(page: Page, click: () => Promise<void>, want: { is?: string; not?: string }): Promise<number> {
  await page.evaluate(() => {
    document.addEventListener('pointerdown', () => ((window as unknown as { t0: number }).t0 = performance.now()), { capture: true, once: true })
  })
  await click()
  const done = await page.waitForFunction(
    (w) => {
      const text = document.querySelector('[role="toolbar"][aria-label="고른 항목"] [aria-live]')?.textContent
      const ok = w.is !== undefined ? text === w.is : text !== w.not
      return ok ? performance.now() - (window as unknown as { t0: number }).t0 : 0
    },
    want,
    { polling: 'raf', timeout: 30_000 },
  )
  return (await done.jsonValue()) as number
}

test('the 누락 list of a 50,050-item project opens, before any 해당 없음 @perf', async ({ page }) => {
  test.skip(!existsSync(BEFORE), `needs ${BEFORE}: IMPORT_TIMING_50K=1 ./gradlew :server:test --tests req.matrix.TraceMatrixTimingTest`)
  await serve(page, BEFORE)
  await loginAs(page, 'admin')
  const times: number[] = []
  for (let run = 0; run < 3; run++) times.push(await openList(page, '', '요구사항 없는 신규 항목'))
  const n = await page.getByRole('tablist', { name: '누락 종류' }).getByRole('tab', { name: /요구사항 없는 신규 항목/ }).textContent()
  console.log(`gaps:first-rows before ${times.map((t) => t.toFixed(0)).join(', ')} ms (${n})`)
  expect(Math.max(...times)).toBeLessThan(2_000)
})

test('the 누락 list, its 해당 없음 list, select all and a Shift range after 2,450 linked and 2,450 해당 없음 @perf', async ({ page }) => {
  test.skip(!existsSync(AFTER), `needs ${AFTER}: IMPORT_TIMING_50K=1 ./gradlew :server:test --tests req.matrix.GapActionsTimingTest`)
  await serve(page, AFTER)
  await loginAs(page, 'admin')
  const gaps: number[] = []
  const setAside: number[] = []
  for (let run = 0; run < 3; run++) {
    gaps.push(await openList(page, '', '요구사항 없는 신규 항목'))
    setAside.push(await openList(page, '&na=1', '해당 없음'))
  }
  const n = await page.getByRole('tablist', { name: '누락 종류' }).getByRole('tab', { name: /요구사항 없는 신규 항목/ }).textContent()
  console.log(`gaps:first-rows after ${gaps.map((t) => t.toFixed(0)).join(', ')} ms; 해당 없음 list ${setAside.map((t) => t.toFixed(0)).join(', ')} ms (${n})`)

  await openList(page, '', '요구사항 없는 신규 항목')
  const all = page.getByRole('checkbox', { name: '전체 선택' })
  const total = ((await page.getByRole('toolbar', { name: '고른 항목' }).textContent()) ?? '').match(/전체 ([\d,]+)건/)![1]
  const selectAll = await clickUntil(page, () => all.click(), { is: `${total}건 선택` })
  const clearAll = await clickUntil(page, () => all.click(), { is: '0건 선택' })
  const boxes = page.locator('table[aria-label="요구사항 없는 신규 항목"] tbody input[type="checkbox"]')
  await boxes.first().click()
  const one = (await page.getByRole('toolbar', { name: '고른 항목' }).locator('[aria-live]').textContent()) ?? ''
  await page.locator('.matrixbox').evaluate((el) => (el.scrollTop = el.scrollHeight / 3))
  const range = await clickUntil(page, () => boxes.nth(10).click({ modifiers: ['Shift'] }), { not: one })
  const ranged = await page.getByRole('toolbar', { name: '고른 항목' }).locator('[aria-live]').textContent()
  console.log(`gaps:select all ${total} ${selectAll.toFixed(0)} ms, clear ${clearAll.toFixed(0)} ms, Shift range to ${ranged} ${range.toFixed(0)} ms`)
  expect(Math.max(...gaps, ...setAside)).toBeLessThan(2_000)
  expect(Math.max(selectAll, clearAll, range)).toBeLessThan(200)
})
