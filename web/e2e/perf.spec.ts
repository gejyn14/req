import { expect, test } from '@playwright/test'
import { loginAs } from './support'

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
