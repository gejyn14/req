import { readFileSync } from 'node:fs'
import { cpus, loadavg } from 'node:os'
import { expect, test, type Browser, type Page } from '@playwright/test'
import * as Y from 'yjs'
import { encode } from '../src/doc/protocol'
import { Drawing, FREE_KINDS, newElement, type BoundKind, type Draft } from '../src/drawing/model'
import { apiAs, listTotal, loginAs, type ApiClient } from './support'

/**
 * The launch rehearsal's browser probes (docs/perf/phase4.md 출시 시험 (R1)): a real Chromium on the rehearsal server while
 * LoadTest day1 runs the whole day beside it. LoadTest starts them once everyone has signed in (`--probe`), with
 * R1_PROBE naming the ids they need. They read the plan's documents and drawings as a VIEWER, so every byte the server
 * stores stays one LoadTest knows; what they write goes to 화면 the plan leaves alone. Run by hand:
 * `R1_PROBE=probe.json PERF=1 E2E_PORT=18380 npx playwright test e2e/rehearsal-perf.spec.ts`.
 */
interface Probe {
  project: number
  biz: number[]
  viewer: string
  password: string
  admin: string
  hot: number[]
  drawings: number[]
  free: number[]
}
const ids: Probe | null = process.env.R1_PROBE ? JSON.parse(readFileSync(process.env.R1_PROBE, 'utf8')) as Probe : null
const r1 = ids!

test.describe.configure({ timeout: 600_000 })
test.skip(!ids, 'needs R1_PROBE: LoadTest day1 --probe writes it')

const load = () => loadavg().map((n) => n.toFixed(2)).join(' ')
const pct = (xs: number[], q: number) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.max(0, Math.ceil(q * xs.length) - 1))]
const fmt = (xs: number[]) => `n ${xs.length}, p50 ${pct(xs, 0.5).toFixed(1)}, p95 ${pct(xs, 0.95).toFixed(1)}, max ${Math.max(...xs).toFixed(1)} ms`

/**
 * A browser of `login`. The web app works in the first project the server lists, and the rehearsal's project DAY1 sits
 * after the shipped one (SWJ), which a launch has alone: the list is answered here with DAY1 only, without a request.
 */
async function person(browser: Browser, login: string): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const day1 = ((await (await apiAs(r1.admin, r1.password)).get('/api/projects')) as { id: number }[]).filter((p) => p.id === r1.project)
  await context.route('**/api/projects', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(day1) }))
  const page = await context.newPage()
  await loginAs(page, login, r1.password)
  return page
}

/** From now on, the frames' lengths from requestAnimationFrame; `stop` answers them. */
async function startFrames(page: Page) {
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
}
const stopFrames = (page: Page) => page.evaluate(() => {
  const w = window as unknown as { frames: number[]; framing: boolean }
  w.framing = false
  return w.frames.slice(1)
})

/** From the next click or Enter to the end of the view computation after it (viewModel.ts), in ms. */
async function armView(page: Page, on: 'click' | 'keydown') {
  await page.evaluate((on) => {
    const w = window as unknown as { viewMs: Promise<number> }
    w.viewMs = new Promise((resolve) => {
      let pressed = Infinity
      window.addEventListener(on, (e) => {
        if (on === 'click' || (e as KeyboardEvent).key === 'Enter') pressed = performance.now()
      }, { capture: true, once: true })
      new PerformanceObserver((list, observer) => {
        const done = list.getEntriesByName('view:compute').find((m) => m.startTime >= pressed)
        if (!done) return
        observer.disconnect()
        resolve(done.startTime + done.duration - pressed)
      }).observe({ type: 'measure' })
    })
  }, on)
}
const viewMs = (page: Page) => page.evaluate(() => (window as unknown as { viewMs: Promise<number> }).viewMs)

test('probe 1: the 20,000-row 화면 list: first screen under 1 s, sort and filter under 200 ms @perf', async ({ browser }) => {
  const page = await person(browser, r1.admin)
  const firsts: number[] = []
  for (let i = 0; i < 3; i++) {
    const at = load()
    await page.goto('/lists/SCREEN')
    await page.waitForFunction(() => performance.getEntriesByName('list:first-render').length > 0, null, { timeout: 30_000 })
    firsts.push(await page.evaluate(() => performance.getEntriesByName('list:first-render')[0].startTime))
    const count = await page.getByLabel('건수').textContent()
    console.log(`probe 1: list:first-render ${firsts.at(-1)!.toFixed(0)} ms (${count}), load ${at}`)
    expect(listTotal(count)).toBeGreaterThanOrEqual(20_000)
  }
  const views: number[] = []
  const header = page.getByRole('columnheader', { name: '화면명', exact: true })
  for (const dir of ['오름차순 정렬', '내림차순 정렬']) {
    await header.hover()
    await page.getByRole('button', { name: '화면명 열 메뉴' }).click()
    await armView(page, 'click')
    const at = load()
    await page.getByRole('menu', { name: '화면명 열' }).getByRole('menuitem', { name: dir }).click()
    views.push(await viewMs(page))
    console.log(`probe 1: ${dir} ${views.at(-1)!.toFixed(1)} ms, load ${at}`)
  }
  await header.hover()
  await page.getByRole('button', { name: '화면명 열 메뉴' }).click()
  await page.getByRole('menu', { name: '화면명 열' }).getByRole('menuitem', { name: '필터…' }).click()
  await page.getByRole('combobox', { name: '조건' }).selectOption('contains')
  const value = page.getByRole('textbox', { name: '값' })
  await value.fill('1234')
  await armView(page, 'keydown')
  const at = load()
  await value.press('Enter')
  views.push(await viewMs(page))
  console.log(`probe 1: filter ${views.at(-1)!.toFixed(1)} ms (${await page.getByLabel('건수').textContent()}), load ${at}`)
  expect(Math.max(...firsts.slice(1))).toBeLessThan(1_000)
  expect(Math.max(...views)).toBeLessThan(200)
  await page.context().close()
})

/** Navigation start (or the tab's click) to the document's text and its highlights on screen. */
const documentDrawn = () => {
  const pm = document.querySelector('.ProseMirror')
  return pm !== null && (pm.textContent ?? '').length > 1_000
}

test('probe 2: a hot document read while 2 to 5 people type in it: the 문서 tab under 1 s @perf', async ({ browser }) => {
  const page = await person(browser, r1.viewer)
  const loads: number[] = []
  const tabs: number[] = []
  for (let i = 0; i < 4; i++) {
    const id = r1.hot[(i * 7) % r1.hot.length]
    const at = load()
    await page.goto(`/items/${id}?tab=document`)
    loads.push(await (await page.waitForFunction((f) => new Function(`return (${f})()`)() && performance.now(), documentDrawn.toString(),
      { polling: 'raf', timeout: 30_000 })).jsonValue() as number)
    await expect(page.locator('.docstatus')).toHaveText('읽기 전용')
    for (let k = 0; k < 3; k++) {
      await page.getByRole('tab', { name: '정보' }).click()
      await expect(page.locator('.ProseMirror')).toHaveCount(0)
      tabs.push(await page.evaluate((f) => new Promise<number>((resolve) => {
        const t0 = performance.now()
        ;([...document.querySelectorAll('[role=tab]')].find((t) => t.textContent!.startsWith('문서')) as HTMLElement).click()
        const drawn = new Function(`return (${f})()`) as () => boolean
        const check = () => (drawn() ? requestAnimationFrame(() => resolve(performance.now() - t0)) : requestAnimationFrame(check))
        check()
      }), documentDrawn.toString()))
    }
    console.log(`probe 2: document ${id}: page load ${loads.at(-1)!.toFixed(0)} ms, tab ${tabs.slice(-3).map((x) => x.toFixed(0)).join(', ')} ms, load ${at}`)
  }
  console.log(`probe 2: 문서 tab ${fmt(tabs)}; page load ${fmt(loads)}`)
  expect(Math.max(...tabs)).toBeLessThan(1_000)
  await page.context().close()
})

type EditorEl = HTMLElement & {
  editor: {
    state: { doc: { descendants(f: (n: { isText: boolean; text?: string }, pos: number) => void): void } }
    chain(): { focus(): { setTextSelection(r: number | { from: number; to: number }): { run(): void } } }
  }
}

/** From now on, keystroke to the paint after it, in ms, for each character typed into the document. */
async function timeKeystrokes(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { lat: number[]; lastInput: number }
    w.lat = []
    document.querySelector('.ProseMirror')!.addEventListener('beforeinput', (e) => {
      const t0 = e.timeStamp
      w.lastInput = performance.timeOrigin + t0
      requestAnimationFrame(() => {
        const ch = new MessageChannel()
        ch.port1.onmessage = () => w.lat.push(performance.now() - t0)
        ch.port2.postMessage(0)
      })
    }, { capture: true })
  })
}

test('probe 3: V4b under the day: 200 threads, keystroke to paint under 50 ms, another\'s keystroke painted under 150 ms @perf', async ({ browser }) => {
  const id = r1.free[0]
  const a = await person(browser, r1.admin)
  const b = await person(browser, r1.admin)
  for (const p of [a, b]) {
    await p.goto(`/items/${id}?tab=document`)
    await expect(p.locator('.docstatus')).toHaveText('저장됨', { timeout: 30_000 })
  }
  const body = (p: Page) => p.getByRole('textbox', { name: '문서' })
  const notes = (p: Page) => p.getByRole('complementary', { name: '문서 댓글' })
  const highlights = (p: Page) => body(p).locator('[data-thread]')
  const have = await highlights(a).evaluateAll((els) => new Set(els.map((e) => e.getAttribute('data-thread'))).size)
  // 200 open threads on its words, made as a person does (selection, Shift+F2, a body, Ctrl+Enter); a rerun adds none
  const ranges = await a.evaluate((want) => {
    const out: { from: number; to: number }[] = []
    ;(document.querySelector('.ProseMirror') as EditorEl).editor.state.doc.descendants((node, pos) => {
      if (!node.isText || (node.text ?? '').length < 20) return
      for (let at = 2; at + 10 < node.text!.length && out.length < want; at += 14) out.push({ from: pos + at, to: pos + at + 8 })
    })
    return out
  }, 200 - have)
  const made = Date.now()
  for (const [i, r] of ranges.entries()) {
    await a.evaluate((r) => (document.querySelector('.ProseMirror') as EditorEl).editor.chain().focus().setTextSelection(r).run(), r)
    await expect(body(a)).toBeFocused()
    await a.keyboard.press('Shift+F2')
    const draft = notes(a).getByRole('region', { name: '새 문서 댓글' })
    await draft.getByRole('textbox', { name: '새 댓글' }).fill(`부하 시험 확인 ${i + 1}`)
    await a.keyboard.press('ControlOrMeta+Enter')
    await expect(draft).toHaveCount(0)
  }
  console.log(`probe 3: ${ranges.length} threads made in ${((Date.now() - made) / 1000).toFixed(0)} s (${have} there before)`)
  await a.reload()
  await expect(a.locator('.docstatus')).toHaveText('저장됨', { timeout: 30_000 })
  await expect.poll(() => highlights(a).evaluateAll((els) => new Set(els.map((e) => e.getAttribute('data-thread'))).size)).toBeGreaterThanOrEqual(200)

  // a and b type 300 characters each at once, about 15 a second, into two paragraphs of the body
  const paragraph = (p: Page, i: number) => body(p).locator('p').nth(i)
  await paragraph(a, 12).click()
  await paragraph(b, 16).click()
  await timeKeystrokes(a)
  const words = '증거금 한도 초과 시 담당자에게 알림을 보낸다 '.repeat(12).slice(0, 300)
  let at = load()
  await Promise.all([a.keyboard.type(words, { delay: 66 }), b.keyboard.type(words, { delay: 66 })])
  const typed = await a.evaluate(() => (window as unknown as { lat: number[] }).lat)
  console.log(`probe 3: keystroke to paint, 200 threads, another typing: ${fmt(typed)}; load ${at}`)

  // a's keystroke on b's screen: from a's last input event to b's paint that shows the word
  const relays: number[] = []
  for (let i = 0; i < 10; i++) {
    const token = `R${i}Q${Date.now() % 100_000}`
    await b.evaluate((token) => {
      const w = window as unknown as { seen: Promise<number> }
      const pm = document.querySelector('.ProseMirror')!
      w.seen = new Promise((resolve) => {
        const o = new MutationObserver(() => {
          if ((pm.textContent ?? '').includes(token)) {
            o.disconnect()
            requestAnimationFrame(() => resolve(performance.timeOrigin + performance.now()))
          }
        })
        o.observe(pm, { subtree: true, childList: true, characterData: true })
      })
    }, token)
    at = load()
    await a.keyboard.type(token, { delay: 20 })
    const seen = await b.evaluate(() => (window as unknown as { seen: Promise<number> }).seen)
    const sent = await a.evaluate(() => (window as unknown as { lastInput: number }).lastInput)
    relays.push(seen - sent)
    await a.waitForTimeout(300)
  }
  console.log(`probe 3: a's keystroke painted on b's screen: ${fmt(relays)}; load ${at}; ${cpus().length} cores`)
  expect(pct(typed, 0.95)).toBeLessThan(50)
  expect(pct(relays, 0.95)).toBeLessThan(150)
  await a.context().close()
  await b.context().close()
})

/** Navigation start to the first frame in which every box in the DOM is measured and shown. */
async function allShown(page: Page, selector: string, atLeast: number): Promise<number> {
  return (await page.waitForFunction(({ selector, atLeast }) => {
    const nodes = [...document.querySelectorAll<HTMLElement>(selector)]
    return nodes.length >= atLeast && nodes.every((n) => n.style.visibility !== 'hidden') && performance.now()
  }, { selector, atLeast }, { polling: 'raf', timeout: 60_000 })).jsonValue() as Promise<number>
}

async function firstRender(page: Page): Promise<number> {
  await page.waitForFunction(() => performance.getEntriesByName('erd:first-render').length > 0, null, { timeout: 60_000 })
  return page.evaluate(() => performance.getEntriesByName('erd:first-render')[0].startTime)
}

test('probe 4: 업무 4\'s 물리 ERD of 500 테이블, cold: first render under 2 s, pan and zoom frames under 33 ms, a list edit on it within 300 ms @perf', async ({ browser }) => {
  const admin = await apiAs(r1.admin, r1.password)
  const biz = r1.biz[4]
  const page = await person(browser, r1.admin)
  const url = `/erd/physical?biz=${biz}`
  // what the server pushes while the frames are counted: the day's edits to 업무 4's 테이블 list redraw the diagram
  const pushed: { at: number; t: string }[] = []
  page.on('websocket', (ws) => ws.on('framereceived', ({ payload }) => {
    pushed.push({ at: Date.now(), t: typeof payload === 'string' ? (/^\{"t":"([^"]+)"/.exec(payload)?.[1] ?? '?') : 'binary' })
  }))
  let at = load()
  await page.goto(url)
  const cold = await firstRender(page)
  await expect.poll(async () => ((await admin.get(`/api/projects/${r1.project}/diagrams/biz/${biz}?type=TABLE`)) as { version: number }).version,
    { timeout: 60_000 }).toBeGreaterThan(0)
  console.log(`probe 4: erd:first-render, unplaced (layout and store) ${cold.toFixed(0)} ms, load ${at}`)
  const runs: number[] = []
  for (let i = 0; i < 3; i++) {
    at = load()
    await page.goto(url)
    const first = await firstRender(page)
    runs.push(await allShown(page, '.react-flow__node', 500))
    console.log(`probe 4: erd:first-render ${first.toFixed(0)} ms, every box shown ${runs.at(-1)!.toFixed(0)} ms, boxes ${await page.locator('.react-flow__node').count()}, load ${at}`)
  }

  const canvas = page.getByRole('region', { name: '물리 ERD 다이어그램' })
  const box = (await canvas.boundingBox())!
  const mid = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  await startFrames(page)
  const panFrom = Date.now()
  at = load()
  await page.mouse.move(mid.x, mid.y)
  for (let i = 0; i < 12; i++) {
    await page.mouse.wheel(0, -120)
    await page.waitForTimeout(30)
  }
  const empty = await page.evaluate(({ x, y, width, height }) => {
    for (let dy = 40; dy < height - 40; dy += 17) {
      for (let dx = 40; dx < width - 260; dx += 17) {
        if (document.elementFromPoint(x + dx, y + dy)?.classList.contains('react-flow__pane')) return { x: x + dx, y: y + dy }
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
  const frames = await stopFrames(page)
  const during = new Map<string, number>()
  for (const p of pushed) if (p.at >= panFrom) during.set(p.t, (during.get(p.t) ?? 0) + 1)
  console.log(`probe 4: pan/zoom frames ${fmt(frames)}, ${frames.filter((f) => f > 20).length} past one frame, `
    + `${(Date.now() - panFrom) / 1000} s; pushed meanwhile ${JSON.stringify(Object.fromEntries(during))}; load ${at}`)

  // a 테이블 in view renamed in the list: from the request leaving here to the new name on the diagram
  const tables = new Map<string, number>()
  for (const it of ((await admin.get(`/api/projects/${r1.project}/items?type=TABLE`)) as { items: { id: number; code: string; bizId: number }[] }).items) {
    if (it.bizId === biz) tables.set(it.code, it.id)
  }
  const lags: number[] = []
  for (let i = 0; i < 5; i++) {
    await canvas.getByRole('button', { name: '전체 보기' }).click()
    await page.waitForTimeout(300)
    const shown = await page.locator('.erd-name').evaluateAll((els) => els.map((e) => e.textContent ?? ''))
    const code = shown.find((c) => tables.has(c) && !c.includes('_R'))!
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
    await admin.post(`/api/projects/${r1.project}/batch`, { edits: [{ itemId: tables.get(code), field: 'code', value: next }] })
    lags.push((await page.evaluate(() => (window as unknown as { seen: Promise<number> }).seen)) - sent)
    console.log(`probe 4: list edit to diagram ${lags.at(-1)} ms, load ${at}`)
    await admin.post(`/api/projects/${r1.project}/batch`, { edits: [{ itemId: tables.get(code), field: 'code', value: code }] })
  }
  expect(Math.max(...runs)).toBeLessThan(2_000)
  expect(pct(frames, 0.95)).toBeLessThan(33)
  expect(Math.max(...lags)).toBeLessThan(300)
  await page.context().close()
})

test('probe 5: 업무 3\'s 논리 ERD of 200 엔터티 while 3 people move boxes: first render under 2 s, frames under 33 ms @perf', async ({ browser }) => {
  const page = await person(browser, r1.admin)
  const url = `/erd/logical?biz=${r1.biz[3]}`
  const runs: number[] = []
  for (let i = 0; i < 4; i++) {
    const at = load()
    await page.goto(url)
    const first = await firstRender(page)
    runs.push(await allShown(page, '.react-flow__node', 200))
    console.log(`probe 5: erd:first-render ${first.toFixed(0)} ms, every box shown ${runs.at(-1)!.toFixed(0)} ms, load ${at}`)
  }
  // the others' drags and stored moves arrive while nobody here touches it: 20 s of frames
  const moved = await page.evaluate(() => {
    const w = window as unknown as { moves: number }
    w.moves = 0
    new MutationObserver((list) => {
      w.moves += list.filter((m) => (m.target as HTMLElement).classList?.contains('react-flow__node')).length
    }).observe(document.querySelector('.react-flow__nodes')!, { subtree: true, attributes: true, attributeFilter: ['style'] })
    return true
  })
  expect(moved).toBe(true)
  await startFrames(page)
  const at = load()
  await page.waitForTimeout(20_000)
  const frames = await stopFrames(page)
  const moves = await page.evaluate(() => (window as unknown as { moves: number }).moves)
  console.log(`probe 5: frames while others move boxes ${fmt(frames)}; ${moves} box moves drawn; load ${at}`)
  expect(Math.max(...runs.slice(1))).toBeLessThan(2_000)
  expect(pct(frames, 0.95)).toBeLessThan(33)
  await page.context().close()
})

test('probe 6: 화면 그리기: a drawing open under 1 s while its 2 editors work; a drag\'s frames under 33 ms; a move on another screen within 300 ms @perf', async ({ browser }) => {
  const viewer = await person(browser, r1.viewer)
  const opens: number[] = []
  for (let i = 0; i < 4; i++) {
    const id = r1.drawings[(i * 3) % r1.drawings.length]
    const at = load()
    await viewer.goto(`/items/${id}?tab=drawing`)
    opens.push(await allShown(viewer, '.drawcanvas .react-flow__node', 80))
    console.log(`probe 6: drawing ${id} open, every element shown ${opens.at(-1)!.toFixed(0)} ms, load ${at}`)
  }
  await viewer.context().close()

  // the probe's own drawing on a 화면 the plan leaves alone: 60 IO 항목, their widgets and 90 free elements
  const admin: ApiClient = await apiAs(r1.admin, r1.password)
  const screenId = r1.free[1]
  const io = (await admin.get(`/api/projects/${r1.project}/items?type=SCREEN_IO&parent=${screenId}`)) as { items: { id: number }[] }
  let rows = io.items.map((i) => i.id)
  if (rows.length < 60) {
    const r = (await admin.post(`/api/projects/${r1.project}/batch`, {
      creates: Array.from({ length: 60 - rows.length }, (_, k) => ({ type: 'SCREEN_IO', parentId: screenId, values: { name: `부하 시험 항목 ${rows.length + k + 1}`, 'fields.io': '입력' } })),
    })) as { createdIds: number[]; rejected: unknown[] }
    expect(r.rejected).toEqual([])
    rows = [...rows, ...r.createdIds]
  }
  const a = await person(browser, r1.admin)
  const url = `/items/${screenId}?tab=drawing`
  await a.goto(url)
  await expect(a.locator('.drawtab .docstatus')).toHaveText('저장됨', { timeout: 30_000 })
  if ((await a.locator('.drawcanvas .react-flow__node').count()) < 150) {
    const kinds: BoundKind[] = ['input', 'select', 'check', 'date', 'output']
    const doc = new Y.Doc()
    const drawing = new Drawing(doc)
    const drafts: Draft[] = rows.slice(0, 60).map((item, k) => newElement(kinds[k % kinds.length], { x: 40 + (k % 3) * 420, y: 40 + Math.floor(k / 3) * 48 }, { item }))
    for (let k = 0; k < 90; k++) drafts.push(newElement(FREE_KINDS[k % FREE_KINDS.length], { x: 1340 + (k % 3) * 520, y: 40 + Math.floor(k / 3) * 200 }))
    drawing.add(drafts)
    const frame = Array.from(encode.update(Y.encodeStateAsUpdate(doc)))
    const acked = await a.evaluate(async ({ id, bytes }) => new Promise<boolean>((resolve) => {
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
  }
  await a.goto(url)
  await allShown(a, '.drawcanvas .react-flow__node', 150)
  await expect(a.locator('.drawtab .docstatus')).toHaveText('저장됨')
  const region = a.getByRole('region', { name: '화면 그림' })
  // the widget of the first IO 항목: its label is the 항목's name
  const first = ((await admin.get(`/api/projects/${r1.project}/items?type=SCREEN_IO&parent=${screenId}`)) as { items: { id: number; name: string }[] })
    .items.find((i) => i.id === rows[0])!.name
  const node = region.locator('.react-flow__node').filter({ has: a.locator('.dw-label', { hasText: first }) }).first()
  const box = (await node.locator('.dw').boundingBox())!
  const from = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  await startFrames(a)
  let at = load()
  await a.mouse.move(from.x, from.y)
  await a.mouse.down()
  for (let i = 1; i <= 40; i++) await a.mouse.move(from.x + i * 8, from.y + i * 5)
  for (let i = 39; i >= 0; i--) await a.mouse.move(from.x + i * 8, from.y + i * 5)
  await a.mouse.up()
  const frames = await stopFrames(a)
  console.log(`probe 6: drag frames ${fmt(frames)}, load ${at}`)

  const b = await person(browser, r1.admin)
  await b.goto(url)
  await allShown(b, '.drawcanvas .react-flow__node', 150)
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
    lags.push((await b.evaluate(() => (window as unknown as { seen: Promise<number> }).seen)) - sent)
    console.log(`probe 6: move to the other screen ${lags.at(-1)} ms, load ${at}`)
    await a.waitForTimeout(150)
  }
  expect(Math.max(...opens.slice(1))).toBeLessThan(1_000)
  expect(pct(frames, 0.95)).toBeLessThan(33)
  expect(Math.max(...lags)).toBeLessThan(300)
  await a.context().close()
  await b.context().close()
})

test('probe 7: the 추적표 of the 50,050-item project: first rows under 2 s @perf', async ({ browser }) => {
  const page = await person(browser, r1.admin)
  const runs: number[] = []
  for (let i = 0; i < 3; i++) {
    const at = load()
    await page.goto('/trace-matrix')
    await page.waitForFunction(() => performance.getEntriesByName('matrix:first-rows').length > 0, null, { timeout: 60_000 })
    runs.push(await page.evaluate(() => performance.getEntriesByName('matrix:first-rows')[0].startTime))
    console.log(`probe 7: matrix:first-rows ${runs.at(-1)!.toFixed(0)} ms (${await page.getByLabel('행 수').textContent()} rows), load ${at}`)
  }
  expect(Math.max(...runs)).toBeLessThan(2_000)
  await page.context().close()
})

/** Start to end of one call, in ms. */
async function timed(f: () => Promise<unknown>): Promise<number> {
  const t0 = performance.now()
  await f()
  return performance.now() - t0
}

/**
 * From a click on 기준선 비교 in the list's open 보기 menu to the paint after its counts show: the marks and the two
 * columns are drawn with them.
 */
const compareOpened = () => new Promise<number>((resolve) => {
  const t0 = performance.now()
  ;(document.querySelector('[role=menuitemcheckbox][aria-label="기준선 비교"]') as HTMLElement).click()
  const check = () => (document.querySelector('[aria-label="비교 결과"]')
    ? requestAnimationFrame(() => resolve(performance.now() - t0))
    : requestAnimationFrame(check))
  check()
})

/** Picks another point in the open compare and resolves with the ms until its counts are drawn. */
const pointPicked = (id: string) => new Promise<number>((resolve) => {
  const before = document.querySelector('[aria-label="비교 결과"]')?.textContent
  const select = document.querySelector('select[aria-label="비교할 시점"]') as HTMLSelectElement
  const t0 = performance.now()
  select.value = id
  select.dispatchEvent(new Event('change', { bubbles: true }))
  const check = () => {
    const counts = document.querySelector('[aria-label="비교 결과"]')
    return counts && counts.textContent !== before ? requestAnimationFrame(() => resolve(performance.now() - t0)) : requestAnimationFrame(check)
  }
  check()
})

test('probe 8: a 기준선 of the whole project mid-day, three times: the 20,000-row list, a document, the bell and an edit inside §6.14 while each is made; the 화면 list compared with it, and with the oldest, under 1 s @perf', async ({ browser }) => {
  const admin = await apiAs(r1.admin, r1.password)
  const viewer = await apiAs(r1.viewer, r1.password)
  const p = r1.project
  // The edits go to a 화면 of the probe's own, unlinked and unowned: no 영향확인 and no note reaches a bell LoadTest counts.
  const created = (await admin.post(`/api/projects/${p}/batch`, { creates: [{ type: 'SCREEN', values: { name: `기준선 중 수정 ${Date.now()}`, biz: r1.biz[0] } }] })) as {
    createdIds: number[]
  }
  const own = created.createdIds[0]
  const reader = await person(browser, r1.viewer)
  await reader.goto(`/items/${r1.hot[0]}?tab=document`)
  await reader.waitForFunction((f) => new Function(`return (${f})()`)(), documentDrawn.toString(), { polling: 'raf', timeout: 30_000 })
  const lists: number[] = []
  const docs: number[] = []
  const bells: number[] = []
  const edits: number[] = []
  const made: number[] = []
  for (let n = 0; n < 3; n++) {
    let done = false
    const at = load()
    const t0 = performance.now()
    const making = admin.post(`/api/projects/${p}/baselines`, { name: `R1 기준선 ${n + 1} ${Date.now()}` }).finally(() => {
      done = true
    })
    for (let i = 0; !done; i++) {
      lists.push(await timed(() => viewer.get(`/api/projects/${p}/items?type=SCREEN`)))
      bells.push(await timed(() => viewer.get(`/api/projects/${p}/notifications/unread`)))
      edits.push(await timed(() => admin.post(`/api/projects/${p}/batch`, {
        edits: [{ itemId: own, field: 'name', value: `기준선 중 수정 ${n}-${i}` }],
      })))
      await reader.getByRole('tab', { name: '정보' }).click()
      await expect(reader.locator('.ProseMirror')).toHaveCount(0)
      docs.push(await reader.evaluate((f) => new Promise<number>((resolve) => {
        const s = performance.now()
        ;([...document.querySelectorAll('[role=tab]')].find((t) => t.textContent!.startsWith('문서')) as HTMLElement).click()
        const drawn = new Function(`return (${f})()`) as () => boolean
        const check = () => (drawn() ? requestAnimationFrame(() => resolve(performance.now() - s)) : requestAnimationFrame(check))
        check()
      }), documentDrawn.toString()))
    }
    const b = (await making) as { id: number; itemCount: number; linkCount: number; documentCount: number }
    made.push(performance.now() - t0)
    console.log(`probe 8: 기준선 ${b.id} made in ${made.at(-1)!.toFixed(0)} ms (${b.itemCount} items, ${b.linkCount} links, ${b.documentCount} documents), load ${at}`)
  }
  console.log(`probe 8: while made: 화면 list GET ${fmt(lists)}; 문서 tab ${fmt(docs)}; bell ${fmt(bells)}; edit ${fmt(edits)}`)
  await reader.context().close()

  const all = (await admin.get(`/api/projects/${p}/baselines`)) as { id: number }[]
  const newest = all[0].id
  const oldest = all[all.length - 1].id
  const apis: number[] = []
  for (let i = 0; i < 3; i++) {
    let rows = 0
    apis.push(await timed(async () => {
      rows = ((await admin.get(`/api/projects/${p}/baselines/changes?type=SCREEN&against=${newest}`)) as { rows: unknown[] }).rows.length
    }))
    console.log(`probe 8: changes GET ${apis.at(-1)!.toFixed(0)} ms (${rows} rows marked), load ${load()}`)
  }
  const page = await person(browser, r1.admin)
  const opens: number[] = []
  const picks: number[] = []
  for (let i = 0; i < 3; i++) {
    await page.goto('/lists/SCREEN')
    await page.waitForFunction(() => performance.getEntriesByName('list:first-render').length > 0, null, { timeout: 30_000 })
    const at = load()
    await page.locator('header.listhead').getByRole('button', { name: '보기', exact: true }).click()
    opens.push(await page.evaluate(compareOpened))
    console.log(`probe 8: 기준선 비교 opened in ${opens.at(-1)!.toFixed(0)} ms (${await page.getByLabel('비교 결과').textContent()}; ${await page.getByLabel('건수').textContent()}), load ${at}`)
    // The heaviest compare: against the oldest baseline, whose rows the day has added to and changed most.
    picks.push(await page.evaluate(pointPicked, String(oldest)))
    console.log(`probe 8: the oldest 기준선 ${oldest} picked in ${picks.at(-1)!.toFixed(0)} ms (${await page.getByLabel('비교 결과').textContent()}), load ${load()}`)
  }
  await expect(page.getByRole('columnheader', { name: '비교', exact: true })).toBeVisible()
  await page.context().close()
  expect(pct(lists, 0.95)).toBeLessThan(1_000)
  expect(pct(docs, 0.95)).toBeLessThan(1_000)
  expect(pct(bells, 0.95)).toBeLessThan(500)
  expect(pct(edits, 0.95)).toBeLessThan(300)
  expect(Math.max(...opens)).toBeLessThan(1_000)
  expect(Math.max(...picks)).toBeLessThan(1_000)
})
