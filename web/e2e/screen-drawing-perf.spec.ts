import { loadavg } from 'node:os'
import { expect, test, type Page } from '@playwright/test'
import * as Y from 'yjs'
import { encode } from '../src/doc/protocol'
import { Drawing, FREE_KINDS, newElement, type BoundKind, type Draft } from '../src/drawing/model'
import { apiAs, loginAs, type ApiClient } from './support'

/**
 * Phase 4 bounds on a 화면 drawn with 150 elements (docs/perf/phase4.md): every element on screen in under 1 s, a p95
 * frame under 33 ms while one is dragged, and a move seen by another viewer within 300 ms. The drawing is written to the
 * 화면's document over /ws/doc as the 그림 tab writes it. Left out of the default run (playwright.config.ts): run it with
 * `PERF=1 E2E_PORT=… npx playwright test e2e/screen-drawing-perf.spec.ts`.
 */
test.describe.configure({ mode: 'serial', timeout: 300_000 })

const BOUND = 60
const FREE = 90
const t = Date.now()
let admin: ApiClient
let ba1: ApiClient
let projectId: number
let bizId: number
let screenId: number
const before = new Map<number, number[]>()

const load = () => loadavg().map((n) => n.toFixed(2)).join(' ')
const p = (xs: number[], q: number) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(q * xs.length))]

test.beforeAll(async ({ browser }) => {
  admin = await apiAs('admin')
  ba1 = await apiAs('ba1')
  const ba2 = await apiAs('ba2')
  projectId = ((await ba1.get('/api/projects')) as { id: number }[])[0].id
  bizId = ((await admin.post(`/api/admin/projects/${projectId}/biz`, { code: `G${t}`, name: `그림 성능 ${t}` })) as { id: number }).id
  const userBiz = (await admin.get(`/api/admin/projects/${projectId}/user-biz`)) as Record<string, number[]>
  for (const who of [ba1, ba2]) {
    const id = ((await who.get('/api/auth/me')) as { id: number }).id
    before.set(id, userBiz[String(id)] ?? [])
    await admin.put(`/api/admin/users/${id}/biz`, { bizIds: [...before.get(id)!, bizId] })
  }
  const batch = async (creates: unknown[]) => {
    const r = (await ba1.post(`/api/projects/${projectId}/batch`, { creates })) as { createdIds: number[]; rejected: unknown[] }
    expect(r.rejected).toEqual([])
    return r.createdIds
  }
  ;[screenId] = await batch([{ type: 'SCREEN', values: { name: `큰 화면 ${t}`, biz: bizId } }])
  const rows = await batch(Array.from({ length: BOUND }, (_, k) => ({
    type: 'SCREEN_IO', parentId: screenId, values: { name: `항목 ${k + 1}`, 'fields.io': k % 4 === 3 ? '출력' : '입력', 'fields.mandatory': k % 3 === 0 },
  })))

  // A form of 60 fields in three columns, with 90 labels, buttons, boxes, tables and pictures about them.
  const kinds: BoundKind[] = ['input', 'select', 'check', 'date', 'output']
  const doc = new Y.Doc()
  const drawing = new Drawing(doc)
  const drafts: Draft[] = rows.map((item, k) =>
    newElement(kinds[k % kinds.length], { x: 40 + (k % 3) * 420, y: 40 + Math.floor(k / 3) * 48 }, { item }))
  for (let k = 0; k < FREE; k++) drafts.push(newElement(FREE_KINDS[k % FREE_KINDS.length], { x: 1340 + (k % 3) * 520, y: 40 + Math.floor(k / 3) * 200 }))
  drawing.add(drafts)
  expect(drawing.elements()).toHaveLength(BOUND + FREE)
  const frame = Array.from(encode.update(Y.encodeStateAsUpdate(doc)))

  // Written as ba1's 그림 tab would: the update on the 화면's document socket, then the server's ACK (101).
  const page = await (await browser.newContext()).newPage()
  await loginAs(page, 'ba1')
  const acked = await page.evaluate(async ({ id, bytes }) => new Promise<boolean>((resolve) => {
    const ws = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/ws/doc/${id}`)
    ws.binaryType = 'arraybuffer'
    let sent = false
    ws.onmessage = (e) => {
      const first = new Uint8Array(e.data as ArrayBuffer)[0]
      if (!sent) {
        sent = true
        ws.send(new Uint8Array(bytes))
      } else if (first === 101) {
        ws.close()
        resolve(true)
      }
    }
    ws.onerror = () => resolve(false)
  }), { id: screenId, bytes: frame })
  expect(acked).toBe(true)
  await page.context().close()
})

test.afterAll(async () => {
  for (const [id, bizIds] of before) await admin.put(`/api/admin/users/${id}/biz`, { bizIds })
})

const region = (page: Page) => page.getByRole('region', { name: '화면 그림' })

/** Navigation start to the frame in which all 150 elements are in the DOM, measured and shown. */
async function allShown(page: Page): Promise<number> {
  return (await page.waitForFunction((n) => {
    const nodes = [...document.querySelectorAll<HTMLElement>('.drawcanvas .react-flow__node')]
    return nodes.length === n && nodes.every((e) => e.style.visibility !== 'hidden') && performance.now()
  }, BOUND + FREE, { polling: 'raf', timeout: 60_000 })).jsonValue() as Promise<number>
}

test('a 화면 drawn with 150 elements: all shown in under 1s, drag p95 frame under 33ms, another viewer sees a move within 300ms @perf', async ({ browser }) => {
  const a = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage()
  await loginAs(a, 'ba1')
  const url = `/items/${screenId}?tab=drawing`

  const runs: number[] = []
  for (let i = 0; i < 4; i++) {
    const at = load()
    await a.goto(url)
    runs.push(await allShown(a))
    console.log(`drawing open, all ${BOUND + FREE} elements shown ${runs.at(-1)!.toFixed(0)} ms, load ${at}`)
  }
  expect(Math.max(...runs.slice(1))).toBeLessThan(1_000)
  await expect(a.locator('.drawtab .docstatus')).toHaveText('저장됨')
  console.log(`first visit (cold chunk cache) ${runs[0].toFixed(0)} ms`)

  // Drag one widget about: frame times from requestAnimationFrame while the mouse moves it 80 steps out and back.
  const node = region(a).locator('.react-flow__node').filter({ has: a.locator('.dw-label', { hasText: /^항목 1$/ }) })
  const box = (await node.locator('.dw').boundingBox())!
  const from = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  await a.evaluate(() => {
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
  let at = load()
  await a.mouse.move(from.x, from.y)
  await a.mouse.down()
  const start = await node.evaluate((e) => (e as HTMLElement).style.transform)
  for (let i = 1; i <= 40; i++) await a.mouse.move(from.x + i * 8, from.y + i * 5)
  expect(await node.evaluate((e) => (e as HTMLElement).style.transform), 'the widget moves with the mouse').not.toBe(start)
  for (let i = 39; i >= 0; i--) await a.mouse.move(from.x + i * 8, from.y + i * 5)
  await a.mouse.up()
  const frames = await a.evaluate(() => {
    const w = window as unknown as { frames: number[]; framing: boolean }
    w.framing = false
    return w.frames.slice(1)
  })
  const p95 = p(frames, 0.95)
  console.log(`drag frames ${frames.length}, p50 ${p(frames, 0.5).toFixed(1)} ms, p95 ${p95.toFixed(1)} ms, max ${Math.max(...frames).toFixed(1)} ms, load ${at}`)
  expect(p95).toBeLessThan(33)

  // ba2 has the drawing open; ba1 moves the chosen widget with the keyboard: from the key to the move on ba2's screen.
  const b = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage()
  await loginAs(b, 'ba2')
  await b.goto(url)
  await allShown(b)
  await expect(b.locator('.drawtab .docstatus')).toHaveText('저장됨')
  await node.locator('.dw').click()
  const id = await node.getAttribute('data-id')
  const lags: number[] = []
  for (let i = 0; i < 6; i++) {
    const was = await b.locator(`.drawcanvas .react-flow__node[data-id="${id}"]`).evaluate((e) => (e as HTMLElement).style.transform)
    await b.evaluate(({ id, was }) => {
      const w = window as unknown as { seen: Promise<number> }
      const el = document.querySelector<HTMLElement>(`.drawcanvas .react-flow__node[data-id="${id}"]`)!
      w.seen = new Promise((resolve) => {
        const o = new MutationObserver(() => {
          if (el.style.transform !== was) {
            o.disconnect()
            resolve(Date.now())
          }
        })
        o.observe(el, { attributes: true, attributeFilter: ['style'] })
      })
    }, { id, was })
    at = load()
    const sent = Date.now()
    await a.keyboard.press(i % 2 ? 'ArrowLeft' : 'ArrowRight')
    const seen = await b.evaluate(() => (window as unknown as { seen: Promise<number> }).seen)
    lags.push(seen - sent)
    console.log(`move to other viewer ${lags.at(-1)} ms, load ${at}`)
    await a.waitForTimeout(150)
  }
  expect(Math.max(...lags)).toBeLessThan(300)
  await b.context().close()
  await a.context().close()
})
