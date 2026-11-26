import { loadavg } from 'node:os'
import { expect, test, type Page } from '@playwright/test'
import { apiAs, loginAs, type ApiClient } from './support'

/**
 * Phase 4 bounds on a 물리 ERD of 500 테이블 × 10 컬럼 (docs/perf/phase4.md): its first boxes on screen in under 2 s, a
 * p95 frame under 33 ms while it is panned and zoomed, and a 테이블 renamed in the list shown on the open diagram within
 * 300 ms. It makes its own 업무 of that size, so the default run leaves it out (playwright.config.ts): run it with
 * `PERF=1 E2E_PORT=… npx playwright test e2e/erd-perf.spec.ts`.
 */
test.describe.configure({ mode: 'serial', timeout: 300_000 })

const TABLES = 500
const COLUMNS = 10
const t = Date.now()
let admin: ApiClient
let ba1: ApiClient
let projectId: number
let bizId: number
let baId: number
let before: number[] = []
const tableIds: number[] = []
const codeOf = (k: number) => `PT${t}_${String(k).padStart(3, '0')}`

const load = () => loadavg().map((n) => n.toFixed(2)).join(' ')
const p = (xs: number[], q: number) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(q * xs.length))]

test.beforeAll(async () => {
  admin = await apiAs('admin')
  ba1 = await apiAs('ba1')
  projectId = ((await ba1.get('/api/projects')) as { id: number }[])[0].id
  bizId = ((await admin.post(`/api/admin/projects/${projectId}/biz`, { code: `Q${t}`, name: `ERD 성능 ${t}` })) as { id: number }).id
  baId = ((await ba1.get('/api/auth/me')) as { id: number }).id
  before = ((await admin.get(`/api/admin/projects/${projectId}/user-biz`)) as Record<string, number[]>)[String(baId)] ?? []
  await admin.put(`/api/admin/users/${baId}/biz`, { bizIds: [...before, bizId] })

  const batch = async (creates: unknown[]) => {
    const r = (await ba1.post(`/api/projects/${projectId}/batch`, { creates })) as { createdIds: number[]; rejected: unknown[] }
    expect(r.rejected).toEqual([])
    return r.createdIds
  }
  tableIds.push(...await batch(Array.from({ length: TABLES }, (_, k) => ({ type: 'TABLE', values: { biz: bizId, code: codeOf(k), name: `성능 테이블 ${k}` } }))))
  const columns = tableIds.flatMap((parentId, k) => Array.from({ length: COLUMNS }, (_, c) => ({
    type: 'TABLE_COLUMN', parentId,
    values: { code: `COL_${k}_${c}`, name: `컬럼 ${c}`, 'fields.data_type': c === 0 ? 'NUMBER' : 'VARCHAR', 'fields.length': '20', 'fields.pk': c === 0 },
  })))
  for (let i = 0; i < columns.length; i += 2_500) await batch(columns.slice(i, i + 2_500))
  // A 관계 from each 테이블 to the next of its group of ten: 450 lines.
  for (let k = 0; k < TABLES; k++) {
    if (k % 10 === 9) continue
    await ba1.post('/api/links', { type: 'ERD_REL', fromId: tableIds[k], toId: tableIds[k + 1], attrs: { cardinality: '1:N' } })
  }
})

test.afterAll(async () => {
  await admin.put(`/api/admin/users/${baId}/biz`, { bizIds: before })
})

async function firstRender(page: Page): Promise<number> {
  await page.waitForFunction(() => performance.getEntriesByName('erd:first-render').length > 0, null, { timeout: 60_000 })
  return page.evaluate(() => performance.getEntriesByName('erd:first-render')[0].startTime)
}

/** Navigation start to the frame in which every box in the DOM has been measured and shown (React Flow hides it till then). */
async function allShown(page: Page): Promise<number> {
  return (await page.waitForFunction(() => {
    const nodes = [...document.querySelectorAll<HTMLElement>('.react-flow__node')]
    return nodes.length > 0 && nodes.every((n) => n.style.visibility !== 'hidden') && performance.now()
  }, null, { polling: 'raf', timeout: 60_000 })).jsonValue() as Promise<number>
}

test('a 물리 ERD of 500 테이블 × 10 컬럼: first boxes in under 2s, pan and zoom p95 frame under 33ms, a list edit shown within 300ms @perf', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await loginAs(page, 'ba1')
  const url = `/erd/physical?biz=${bizId}`

  // The first visit lays the 500 boxes out and stores their places; the visits after it draw from the stored places.
  let at = load()
  await page.goto(url)
  const placing = await firstRender(page)
  await expect.poll(async () => ((await ba1.get(`/api/projects/${projectId}/diagrams/biz/${bizId}?type=TABLE`)) as { version: number }).version,
    { timeout: 30_000 }).toBeGreaterThan(0)
  console.log(`erd:first-render, unplaced (layout and store) ${placing.toFixed(0)} ms, load ${at}`)
  const diagramId = ((await ba1.get(`/api/projects/${projectId}/diagrams/biz/${bizId}?type=TABLE`)) as { id: number }).id
  const gets: number[] = []
  let bytes = 0
  for (let i = 0; i < 8; i++) {
    const start = performance.now()
    bytes = JSON.stringify(await ba1.get(`/api/diagrams/${diagramId}`)).length
    if (i >= 3) gets.push(performance.now() - start)
  }
  console.log(`GET /api/diagrams/{id} p50 ${p(gets, 0.5).toFixed(0)} ms, max ${Math.max(...gets).toFixed(0)} ms, ${bytes} bytes of JSON, load ${load()}`)

  const runs: number[] = []
  for (let i = 0; i < 3; i++) {
    at = load()
    await page.goto(url)
    const first = await firstRender(page)
    runs.push(await allShown(page))
    console.log(`erd:first-render ${first.toFixed(0)} ms, every box shown ${runs.at(-1)!.toFixed(0)} ms, boxes in DOM ${await page.locator('.react-flow__node').count()}, lines ${await page.locator('.erd-rel').count()}, load ${at}`)
  }
  expect(Math.max(...runs)).toBeLessThan(2_000)

  // Pan and zoom: frame times while the wheel zooms in and out and the pane is dragged about.
  const canvas = page.getByRole('region', { name: '물리 ERD 다이어그램' })
  const box = (await canvas.boundingBox())!
  const mid = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  await page.evaluate(() => {
    const w = window as unknown as { frames: number[]; framing: boolean }
    w.frames = []
    w.framing = true
    let last = performance.now()
    const tick = (now: number) => {
      w.frames.push(now - last)
      last = now
      if (w.framing) requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
  at = load()
  await page.mouse.move(mid.x, mid.y)
  for (let i = 0; i < 12; i++) {
    await page.mouse.wheel(0, -120)
    await page.waitForTimeout(30)
  }
  const empty = await page.evaluate(({ x, y, width, height }) => {
    for (let dy = 40; dy < height - 40; dy += 17) {
      for (let dx = 40; dx < width - 260; dx += 17) {
        const el = document.elementFromPoint(x + dx, y + dy)
        if (el?.classList.contains('react-flow__pane')) return { x: x + dx, y: y + dy }
      }
    }
    return null
  }, box)
  expect(empty, 'a bare spot of the pane to drag').not.toBeNull()
  await page.mouse.move(empty!.x, empty!.y)
  await page.mouse.down()
  for (let i = 0; i < 40; i++) await page.mouse.move(empty!.x - i * 12, empty!.y - i * 6)
  for (let i = 0; i < 40; i++) await page.mouse.move(empty!.x - 480 + i * 12, empty!.y - 240 + i * 6)
  await page.mouse.up()
  await page.mouse.move(mid.x, mid.y)
  for (let i = 0; i < 16; i++) {
    await page.mouse.wheel(0, 120)
    await page.waitForTimeout(30)
  }
  const frames = await page.evaluate(() => {
    const w = window as unknown as { frames: number[]; framing: boolean }
    w.framing = false
    return w.frames.slice(1)
  })
  const p95 = p(frames, 0.95)
  console.log(`pan/zoom frames ${frames.length}, p50 ${p(frames, 0.5).toFixed(1)} ms, p95 ${p95.toFixed(1)} ms, max ${Math.max(...frames).toFixed(1)} ms, load ${at}`)
  expect(p95).toBeLessThan(33)

  // A 테이블 in view renamed in the list: from the request leaving here to the new name on the open diagram.
  const lags: number[] = []
  for (let i = 0; i < 5; i++) {
    await canvas.getByRole('button', { name: '전체 보기' }).click()
    await page.waitForTimeout(300)
    const shown = await page.locator('.erd-name').evaluateAll((els) => els.map((e) => e.textContent ?? ''))
    const code = shown.find((c) => c.startsWith(`PT${t}_`) && !c.includes('_R'))!
    const id = tableIds[Number(code.split('_')[1])]
    const next = `${code}_R${i}`
    await page.evaluate((name) => {
      const w = window as unknown as { seen: Promise<number> }
      w.seen = new Promise((resolve) => {
        const o = new MutationObserver(() => {
          if ([...document.querySelectorAll('.erd-name')].some((e) => e.textContent === name)) {
            o.disconnect()
            resolve(Date.now())
          }
        })
        o.observe(document.body, { subtree: true, childList: true, characterData: true })
      })
    }, next)
    at = load()
    const sent = Date.now()
    await ba1.post(`/api/projects/${projectId}/batch`, { edits: [{ itemId: id, field: 'code', value: next }] })
    const seen = await page.evaluate(() => (window as unknown as { seen: Promise<number> }).seen)
    lags.push(seen - sent)
    console.log(`list edit to diagram ${lags.at(-1)} ms, load ${at}`)
  }
  expect(Math.max(...lags)).toBeLessThan(300)
})
