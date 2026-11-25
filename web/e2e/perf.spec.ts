import { existsSync, readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { apiAs, loginAs } from './support'

/** The 50,050-item project's 추적표 as the server answered it (TraceMatrixTimingTest writes it, docs/perf/phase2.md). */
const MATRIX_50K = process.env.MATRIX_JSON ?? '../server/build/trace-matrix-50k.json'

/**
 * P6: the 추적표 of a 50,050-item project in under 2 s. The server's part (the GET, p95 about 0.2 s) is timed by
 * TraceMatrixTimingTest; this is the browser's part on that same answer, served from the file: navigation start to the
 * first rows on screen (TraceMatrixPage). The two add up to the page's time.
 */
test('a 50,050-item 추적표 draws its first rows in under 2s @perf', async ({ page }) => {
  test.skip(!existsSync(MATRIX_50K), `needs ${MATRIX_50K}: IMPORT_TIMING_50K=1 ./gradlew :server:test --tests req.matrix.TraceMatrixTimingTest`)
  const body = readFileSync(MATRIX_50K)
  await page.route('**/api/projects/*/trace-matrix', (route) => route.fulfill({ status: 200, contentType: 'application/json', body }))
  await loginAs(page, 'ba1')

  await page.goto('/trace-matrix')
  await page.waitForFunction(() => performance.getEntriesByName('matrix:first-rows').length > 0, null, { timeout: 30_000 })
  const firstRows = await page.evaluate(() => performance.getEntriesByName('matrix:first-rows')[0].startTime)
  const rows = await page.getByLabel('행 수').textContent()
  console.log(`matrix:first-rows ${firstRows.toFixed(0)} ms (${rows} rows, ${(body.length / 1e6).toFixed(1)} MB of JSON)`)
  expect(Number((rows ?? '').replace(/\D/g, ''))).toBeGreaterThanOrEqual(1_000)
  expect(firstRows).toBeLessThan(2_000)
})

/**
 * Spec 6.14 on a 20,000-row list: its first screen in under 1s, a filter in under 200ms. Needs a server seeded with
 * 20,000 screens of 증거금 (the load test's --seed 20000, docs/perf/phase1.md), so the default run leaves it out
 * (playwright.config.ts): run it with `PERF=1 npx playwright test --grep @perf`.
 */
test('a 20,000-row list draws its first rows in under 1s and filters in under 200ms @perf', async ({ page }) => {
  await loginAs(page, 'ba1')

  // Navigation start (the document's time origin) to the first paint that shows rows (Grid.tsx).
  await page.goto('/lists/SCREEN')
  await page.waitForFunction(() => performance.getEntriesByName('list:first-render').length > 0, null, { timeout: 30_000 })
  const firstRender = await page.evaluate(() => performance.getEntriesByName('list:first-render')[0].startTime)
  const count = await page.getByLabel('건수').textContent()
  const total = Number((count ?? '').replace(/[^\d/]/g, '').split('/').at(-1))
  console.log(`list:first-render ${firstRender.toFixed(0)} ms (${count})`)
  expect(total, 'rows in the list').toBeGreaterThanOrEqual(20_000)
  expect(firstRender).toBeLessThan(1_000)

  // 화면명 contains a value: from the Enter that applies it to the end of the next view computation (viewModel.ts).
  await page.getByRole('columnheader', { name: '화면명', exact: true }).hover()
  await page.getByRole('button', { name: '화면명 열 메뉴' }).click()
  await page.getByRole('menu', { name: '화면명 열' }).getByRole('menuitem', { name: '필터…' }).click()
  await page.getByRole('combobox', { name: '조건' }).selectOption('contains')
  const value = page.getByRole('textbox', { name: '값' })
  await value.fill('1234')
  await page.evaluate(() => {
    const w = window as unknown as { filterMs: Promise<number> }
    w.filterMs = new Promise((resolve) => {
      let pressed = Infinity
      window.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') pressed = performance.now()
      }, { capture: true, once: true })
      new PerformanceObserver((list, observer) => {
        const done = list.getEntriesByName('view:compute').find((m) => m.startTime >= pressed)
        if (!done) return
        observer.disconnect()
        resolve(done.startTime + done.duration - pressed)
      }).observe({ type: 'measure' })
    })
  })
  await value.press('Enter')
  const filter = await page.evaluate(() => (window as unknown as { filterMs: Promise<number> }).filterMs)
  await expect(page.getByLabel('건수')).toContainText(/^[\d,]+ \/ /)
  console.log(`filter ${filter.toFixed(1)} ms (${await page.getByLabel('건수').textContent()})`)
  expect(filter).toBeLessThan(200)
})

/** The 50,050-item project's 프로그램 list as the server answered it (ListPayloadTimingTest writes it, docs/perf/phase2.md). */
const PROGRAMS_50K = process.env.LIST_JSON ?? '../server/build/list-50k-program.json'

/**
 * The 8,000-row 프로그램 list of the 50,050-item project, with its 133,277 links: its first screen in under 1s. The
 * server's part is timed by ListPayloadTimingTest; this is the browser's part on that same answer, served from the
 * file: navigation start to the first paint that shows rows.
 */
test('the 50k project\'s 8,000-row 프로그램 list draws its first rows in under 1s @perf', async ({ page }) => {
  test.skip(!existsSync(PROGRAMS_50K), `needs ${PROGRAMS_50K}: IMPORT_TIMING_50K=1 ./gradlew :server:test --tests req.item.ListPayloadTimingTest`)
  const body = readFileSync(PROGRAMS_50K)
  await page.route((url) => url.pathname.endsWith('/items') && url.searchParams.get('type') === 'PROGRAM',
    (route) => route.fulfill({ status: 200, contentType: 'application/json', body }))
  await loginAs(page, 'dev1')

  await page.goto('/lists/PROGRAM')
  await page.waitForFunction(() => performance.getEntriesByName('list:first-render').length > 0, null, { timeout: 30_000 })
  const firstRender = await page.evaluate(() => performance.getEntriesByName('list:first-render')[0].startTime)
  const count = await page.getByLabel('건수').textContent()
  const total = Number((count ?? '').replace(/[^\d/]/g, '').split('/').at(-1))
  console.log(`list:first-render 프로그램 ${firstRender.toFixed(0)} ms (${count}, ${(body.length / 1e6).toFixed(1)} MB of JSON)`)
  expect(total, 'rows in the list').toBeGreaterThanOrEqual(8_000)
  expect(firstRender).toBeLessThan(1_000)
})

/**
 * The same 20,000 screens as a 기준선 holds them: navigation start to the first rows of the read-only list, under 1s.
 * The baseline is taken for the test and deleted after it.
 */
test('a 20,000-row baseline list draws its first rows in under 1s @perf', async ({ page }) => {
  const admin = await apiAs('admin')
  const projectId = ((await admin.get('/api/projects')) as { id: number }[])[0].id
  const t0 = Date.now()
  const baseline = (await admin.post(`/api/projects/${projectId}/baselines`, { name: `성능 ${Date.now()}` })) as { id: number; itemCount: number; linkCount: number }
  console.log(`baseline create ${Date.now() - t0} ms over HTTP (${baseline.itemCount} items, ${baseline.linkCount} links)`)
  try {
    await loginAs(page, 'ba1')
    await page.goto(`/baselines/${baseline.id}/lists/SCREEN`)
    await page.waitForFunction(() => performance.getEntriesByName('list:first-render').length > 0, null, { timeout: 30_000 })
    const firstRender = await page.evaluate(() => performance.getEntriesByName('list:first-render')[0].startTime)
    const count = await page.getByLabel('건수').textContent()
    const total = Number((count ?? '').replace(/[^\d/]/g, '').split('/').at(-1))
    console.log(`baseline list:first-render ${firstRender.toFixed(0)} ms (${count})`)
    expect(total, 'rows in the list').toBeGreaterThanOrEqual(20_000)
    expect(firstRender).toBeLessThan(1_000)
  } finally {
    await admin.del(`/api/projects/${projectId}/baselines/${baseline.id}`)
  }
})

/**
 * 개발 명세 of the same 50,050-item project (DevSpecTimingTest writes the answers): the widest BA 요구사항, a 테이블 of
 * 300 컬럼 and the hub 테이블 with the most 사용처. The server's part is timed there; this is the browser's part on the
 * same answer: navigation start to the page's sections on screen, under 1s.
 */
for (const name of ['ba', 'table300', 'hub']) {
  test(`the 개발 명세 of the 50k project's ${name} draws in under 1s @perf`, async ({ page }) => {
    const file = `../server/build/spec-50k-${name}.json`
    test.skip(!existsSync(file), `needs ${file}: IMPORT_TIMING_50K=1 ./gradlew :server:test --tests req.spec.DevSpecTimingTest`)
    const body = readFileSync(file)
    const spec = JSON.parse(body.toString()) as { root: { item: { id: number } } }
    await page.route('**/api/items/*/spec', (route) => route.fulfill({ status: 200, contentType: 'application/json', body }))
    await loginAs(page, 'dev1')

    await page.goto(`/items/${spec.root.item.id}/spec`)
    await page.waitForFunction(() => performance.getEntriesByName('spec:first-section').length > 0, null, { timeout: 30_000 })
    const first = await page.evaluate(() => performance.getEntriesByName('spec:first-section')[0].startTime)
    const rows = await page.locator('.specpage tr').count()
    console.log(`spec:first-section ${name} ${first.toFixed(0)} ms (${rows} table rows, ${(body.length / 1e3).toFixed(0)} kB of JSON)`)
    expect(first).toBeLessThan(1_000)
  })
}
