import { cpus, loadavg } from 'node:os'
import { expect, test, type Browser, type Page } from '@playwright/test'
import { apiAs, loginAs, type ApiClient } from './support'

test.describe.configure({ mode: 'serial' })

let ba1: ApiClient
let admin: ApiClient
let projectId: number
let mgId: number
let ba2Id: number
let ba2Biz: number[]

// ba2 works in 회계 (AC); for one 화면 of 증거금 (MG) both BAs may write, so ba2 gets MG too while this file runs.
test.beforeAll(async () => {
  ba1 = await apiAs('ba1')
  admin = await apiAs('admin')
  projectId = ((await ba1.get('/api/projects')) as { id: number }[])[0].id
  mgId = ((await ba1.get(`/api/projects/${projectId}/biz`)) as { id: number; code: string }[]).find((b) => b.code === 'MG')!.id
  ba2Id = ((await (await apiAs('ba2')).get('/api/auth/me')) as { id: number }).id
  ba2Biz = ((await admin.get(`/api/admin/projects/${projectId}/user-biz`)) as Record<string, number[]>)[String(ba2Id)] ?? []
  await admin.put(`/api/admin/users/${ba2Id}/biz`, { bizIds: [...new Set([...ba2Biz, mgId])] })
})

test.afterAll(async () => {
  await admin.put(`/api/admin/users/${ba2Id}/biz`, { bizIds: ba2Biz })
})

async function screen(name: string): Promise<number> {
  const r = (await ba1.post(`/api/projects/${projectId}/batch`, { creates: [{ type: 'SCREEN', values: { name, biz: mgId } }] })) as {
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

async function openDocument(page: Page, id: number) {
  await page.goto(`/items/${id}`)
  await page.getByRole('tab', { name: '문서' }).click()
  await expect(page.locator('.docstatus')).toHaveText('저장됨')
}

const body = (page: Page) => page.getByRole('textbox', { name: '문서' })
const paragraph = (page: Page, i: number) => body(page).locator('p').nth(i)
/** The `i`-th paragraph's text without the others' carets, whose name tags sit inside it. */
const textOf = (page: Page, i: number) => expect.poll(() => paragraph(page, i).evaluate((el) => {
  const copy = el.cloneNode(true) as HTMLElement
  copy.querySelectorAll('.collaboration-carets__caret').forEach((c) => c.remove())
  return copy.textContent
}))
const notes = (page: Page) => page.getByRole('complementary', { name: '문서 댓글' })
const highlights = (page: Page) => body(page).locator('[data-thread]')
const bell = (page: Page) => page.locator('.bell').getByRole('button', { name: /^알림/ })

/** Selects the `i`-th paragraph's text (Home and End move no caret in a macOS browser, so by a triple click). */
const selectParagraph = (page: Page, i: number) => paragraph(page, i).click({ clickCount: 3 })

const SENTENCE = '주문일자는 영업일 기준으로 정합니다.'

test('ba1 comments on a sentence and calls ba2; ba2 sees it live and from the bell; it stays on its words while ba2 writes above; resolving clears it for both', async ({ browser }) => {
  const name = `문서 댓글 화면 ${Date.now()}`
  const id = await screen(name)
  const a = await person(browser, 'ba1')
  const b = await person(browser, 'ba2')
  await openDocument(a, id)
  await body(a).click()
  await a.keyboard.type('화면 개요입니다.')
  await a.keyboard.press('Enter')
  await a.keyboard.type(SENTENCE)
  await a.keyboard.press('Enter')
  await a.keyboard.type('끝.')
  await openDocument(b, id)
  await textOf(b, 1).toBe(SENTENCE)

  // ba1 selects the sentence; 댓글 by the selection opens a composer for it
  await selectParagraph(a, 1)
  await a.locator('.dselbtn').click()
  const draft = notes(a).getByRole('region', { name: '새 문서 댓글' })
  await expect(draft.locator('.cquote')).toHaveText(SENTENCE)
  const box = draft.getByRole('textbox', { name: '새 댓글' })
  await expect(box).toBeFocused()
  await a.keyboard.type('영업일 기준을 확인해 주세요 @이서')
  await expect(draft.getByRole('listbox', { name: '사용자 선택' }).getByRole('option', { name: /이서연/ })).toBeVisible()
  await a.keyboard.press('Enter')
  await a.keyboard.press('ControlOrMeta+Enter')
  const threadA = notes(a).getByRole('article', { name: '댓글 스레드 · 문서' })
  await expect(threadA).toContainText('영업일 기준을 확인해 주세요')
  await expect(threadA.locator('.mention')).toHaveText('@이서연')
  await expect(highlights(a)).toHaveText([SENTENCE])

  // ba2: the highlight and the 문서 count arrive without a reload
  await expect(highlights(b)).toHaveText([SENTENCE], { timeout: 5000 })
  await expect(b.getByRole('tab', { name: /^문서/ })).toHaveText('문서 1')
  await a.screenshot({ path: test.info().outputPath('range-comment-ba1-1440.png') })

  // ba2's bell: the note opens the item on 문서 with that thread shown and its words marked
  await b.goto('/')
  await bell(b).click()
  const note = b.getByRole('dialog', { name: '알림' }).getByRole('listitem').filter({ hasText: name }).first()
  await expect(note).toContainText('김민준님이 언급했습니다')
  await note.getByRole('button').click()
  await expect(b).toHaveURL(new RegExp(`/items/${id}\\?tab=document&thread=\\d+$`))
  await expect(b.getByRole('tab', { name: /^문서/ })).toHaveAttribute('aria-selected', 'true')
  const threadB = notes(b).locator('[aria-current="true"]').getByRole('article', { name: '댓글 스레드 · 문서' })
  await expect(threadB).toContainText('영업일 기준을 확인해 주세요')
  await expect(body(b).locator('.drange.on')).toHaveText(SENTENCE)
  await b.screenshot({ path: test.info().outputPath('range-comment-panel-1440.png') })

  // ba2 writes a paragraph above it: the highlight stays on the same words for both
  await paragraph(b, 0).click({ position: { x: 1, y: 4 } })
  await b.keyboard.press('Enter')
  await b.keyboard.press('ArrowUp')
  await b.keyboard.type('맨 위에 새로 쓴 문단입니다. 기준은 아래에 적습니다.')
  for (const p of [a, b]) {
    await textOf(p, 0).toBe('맨 위에 새로 쓴 문단입니다. 기준은 아래에 적습니다.')
    await expect(highlights(p)).toHaveText([SENTENCE])
    await expect(paragraph(p, 2).locator('[data-thread]')).toHaveText(SENTENCE)
  }

  // ba2 replies and resolves: the highlight goes for both
  await threadB.getByRole('button', { name: '답글' }).click()
  await b.keyboard.type('토요일은 빼고 정합니다')
  await b.keyboard.press('ControlOrMeta+Enter')
  await expect(threadB).toContainText('토요일은 빼고 정합니다')
  await expect(threadA).toContainText('토요일은 빼고 정합니다', { timeout: 5000 })
  await threadB.getByRole('button', { name: '해결' }).click()
  for (const p of [a, b]) await expect(highlights(p)).toHaveCount(0, { timeout: 5000 })
  await expect(a.getByRole('tab', { name: /^문서/ })).toHaveText('문서')

  // the 댓글 tab lists it as 문서, with its words
  await a.getByRole('tab', { name: /^댓글/ }).click()
  const listed = a.getByRole('article', { name: '댓글 스레드 · 문서' })
  await expect(listed.locator('.cquote')).toHaveText(SENTENCE)
  await expect(listed).toContainText('해결됨')

  await a.context().close()
  await b.context().close()
})

test('a thread whose words were deleted stays, with its words struck through', async ({ browser }) => {
  const id = await screen(`지운 글 화면 ${Date.now()}`)
  const a = await person(browser, 'ba1')
  await openDocument(a, id)
  await body(a).click()
  await a.keyboard.type('첫 문장입니다.')
  await a.keyboard.press('Enter')
  await a.keyboard.type('나중에 지울 문장입니다.')
  await a.keyboard.press('Enter')
  await a.keyboard.type('끝 문장입니다.')
  await selectParagraph(a, 1)
  await a.keyboard.press('Shift+F2')
  await a.keyboard.type('이 문장은 빼도 됩니까')
  await a.keyboard.press('ControlOrMeta+Enter')
  const thread = notes(a).getByRole('article', { name: '댓글 스레드 · 문서' })
  await expect(thread).toContainText('이 문장은 빼도 됩니까')
  await expect(highlights(a)).toHaveText(['나중에 지울 문장입니다.'])

  await selectParagraph(a, 1)
  await a.keyboard.press('Backspace')
  await expect(highlights(a)).toHaveCount(0)
  await expect(thread.locator('.cquote.gone del')).toHaveText('나중에 지울 문장입니다.')
  await expect(thread).toContainText('원문이 지워졌습니다')
  await a.screenshot({ path: test.info().outputPath('range-comment-deleted-1440.png') })
  await a.context().close()
})

/**
 * From now on, the longest stretch in ms during which the page drew no highlight, as `window.dark()` reads it, and
 * whether 문서 댓글 ever said the words were deleted, as `window.goneShown`.
 */
async function watchDark(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { dark: () => number; goneShown: boolean }
    let since: number | null = null
    let longest = 0
    w.goneShown = false
    const look = () => {
      const lit = document.querySelector('.ProseMirror [data-thread]') !== null
      if (!lit && since === null) since = performance.now()
      if (lit && since !== null) {
        longest = Math.max(longest, performance.now() - since)
        since = null
      }
      w.goneShown ||= document.querySelector('[aria-label="문서 댓글"]')?.textContent?.includes('원문이 지워졌습니다') ?? false
    }
    new MutationObserver(look).observe(document.body, { childList: true, subtree: true, attributes: true, characterData: true })
    w.dark = () => Math.max(longest, since === null ? 0 : performance.now() - since)
  })
}

test('ba2 joins the commented paragraph into the one above; ba1 sees the same words highlighted with no reload', async ({ browser }) => {
  const id = await screen(`문단 합치기 화면 ${Date.now()}`)
  const a = await person(browser, 'ba1')
  const b = await person(browser, 'ba2')
  await openDocument(a, id)
  await body(a).click()
  await a.keyboard.type('화면 개요입니다.')
  await a.keyboard.press('Enter')
  await a.keyboard.type(SENTENCE)
  await a.keyboard.press('Enter')
  await a.keyboard.type('끝.')
  await selectParagraph(a, 1)
  await a.keyboard.press('Shift+F2')
  await a.keyboard.type('영업일 기준을 확인해 주세요')
  await a.keyboard.press('ControlOrMeta+Enter')
  const thread = notes(a).getByRole('article', { name: '댓글 스레드 · 문서' })
  await expect(thread).toContainText('영업일 기준을 확인해 주세요')
  await openDocument(b, id)
  for (const p of [a, b]) await expect(highlights(p)).toHaveText([SENTENCE], { timeout: 5000 })
  await a.evaluate(() => ((window as unknown as { kept: boolean }).kept = true))
  await watchDark(a)

  // Backspace at the start of the sentence's paragraph (right after the end of the one above) joins it to that one
  const above = (await paragraph(b, 0).boundingBox())!
  await b.mouse.click(above.x + above.width - 2, above.y + above.height / 2)
  await b.keyboard.press('ArrowRight')
  await b.keyboard.press('Backspace')
  for (const p of [b, a]) {
    await textOf(p, 0).toBe(`화면 개요입니다.${SENTENCE}`)
    await expect(highlights(p)).toHaveText([SENTENCE], { timeout: 5000 })
  }
  await expect(thread).not.toContainText('원문이 지워졌습니다')
  expect(await a.evaluate(() => (window as unknown as { kept?: boolean }).kept)).toBe(true)
  await a.screenshot({ path: test.info().outputPath('range-comment-joined-1440.png') })

  // ba2 takes the join back: the paragraphs part again, and the words stay highlighted for both
  await b.keyboard.press('ControlOrMeta+z')
  for (const p of [b, a]) {
    await textOf(p, 1).toBe(SENTENCE)
    await expect(highlights(p)).toHaveText([SENTENCE], { timeout: 5000 })
  }
  await a.waitForTimeout(1_000)
  const seen = await a.evaluate(() => {
    const w = window as unknown as { dark: () => number; goneShown: boolean }
    return { dark: w.dark(), gone: w.goneShown }
  })
  console.log(`through the join and its undo, ba1 drew no highlight for ${seen.dark.toFixed(0)} ms at most; 문서 댓글 said deleted: ${seen.gone}`)
  expect(seen.gone).toBe(false)
  expect(seen.dark).toBe(0)

  // and the place was saved: ba1 opening the document again finds the words
  await openDocument(a, id)
  await expect(highlights(a)).toHaveText([SENTENCE])
  await expect(thread).not.toContainText('원문이 지워졌습니다')
  await a.context().close()
  await b.context().close()
})

/** A synthetic 화면설계서 of `pages` pages: each a heading, 20 paragraphs of about 90 characters and a 3-item list. */
function longDocument(pages: number) {
  const text = (s: string) => [{ type: 'text', text: s }]
  const content: object[] = []
  for (let p = 1; p <= pages; p++) {
    content.push({ type: 'heading', attrs: { level: 2 }, content: text(`${p}. 주문 처리 단계 ${p}`) })
    for (let i = 1; i <= 20; i++) {
      content.push({
        type: 'paragraph',
        content: text(`문단 ${p}-${i}: 주문일자는 영업일 기준으로 정하고, 접수 시각이 마감 뒤이면 다음 영업일로 넘깁니다. 금액은 원 단위로 반올림합니다.`),
      })
    }
    content.push({
      type: 'bulletList',
      content: ['고객 번호', '주문 수량', '결제 수단'].map((s) => ({ type: 'listItem', content: [{ type: 'paragraph', content: text(`${s} 확인 ${p}`) }] })),
    })
  }
  return { type: 'doc', content }
}

type EditorEl = HTMLElement & {
  editor: {
    state: { doc: { descendants(f: (n: { isText: boolean; text?: string }, pos: number) => void): void } }
    commands: { setContent(c: object): void }
    chain(): { focus(): { setTextSelection(r: number | { from: number; to: number }): { run(): void } } }
  }
}

/** From now on, keystroke to the paint after it, in ms, for each character typed into the document. */
async function timeKeystrokes(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { lat: number[] }
    w.lat = []
    document.querySelector('.ProseMirror')!.addEventListener('beforeinput', (e) => {
      const t0 = e.timeStamp
      requestAnimationFrame(() => {
        const ch = new MessageChannel()
        ch.port1.onmessage = () => w.lat.push(performance.now() - t0)
        ch.port2.postMessage(0)
      })
    }, { capture: true })
  })
}
const latencies = (page: Page) => page.evaluate(() => (window as unknown as { lat: number[] }).lat)

/** From now on, Enter or Backspace to the paint after it, in ms: ProseMirror takes those keys before any input event. */
async function timeBreaks(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { breaks: number[] }
    w.breaks = []
    document.querySelector('.ProseMirror')!.addEventListener('keydown', (e) => {
      if ((e as KeyboardEvent).key !== 'Enter' && (e as KeyboardEvent).key !== 'Backspace') return
      const t0 = e.timeStamp
      requestAnimationFrame(() => {
        const ch = new MessageChannel()
        ch.port1.onmessage = () => w.breaks.push(performance.now() - t0)
        ch.port2.postMessage(0)
      })
    }, { capture: true })
  })
}
const pct = (xs: number[], p: number) => [...xs].sort((x, y) => x - y)[Math.min(xs.length - 1, Math.ceil((p / 100) * xs.length) - 1)]
const fmt = (xs: number[]) => `n ${xs.length}, p50 ${pct(xs, 50).toFixed(1)}, p95 ${pct(xs, 95).toFixed(1)}, max ${Math.max(...xs).toFixed(1)} ms`

/**
 * V4b's bounds on a 30-page document with 200 open threads on its text: a keystroke paints in under 50 ms (p95) while
 * another person types in it too, and the 문서 tab opens (the text, every highlight and the panel's 200 threads drawn)
 * in under 1 s. The same typing is timed before the threads exist, for the difference. Run with
 * `PERF=1 npx playwright test e2e/range-comment.spec.ts --grep @perf` against any e2e server; it needs no seed.
 */
test('a 30-page document with 200 open threads: keystroke to paint under 50 ms (p95), the 문서 tab open under 1 s @perf', async ({ browser }) => {
  test.setTimeout(600_000)
  const load = () => loadavg().map((l) => l.toFixed(2)).join(' ')
  const id = await screen(`문서 댓글 성능 ${Date.now()}`)
  const a = await person(browser, 'ba1')
  const b = await person(browser, 'ba2')
  await openDocument(a, id)
  await a.evaluate((doc) => (document.querySelector('.ProseMirror') as EditorEl).editor.commands.setContent(doc), longDocument(30))
  await expect(a.locator('.docstatus')).toHaveText('저장됨', { timeout: 30_000 })
  const chars = await a.evaluate(() => document.querySelector('.ProseMirror')!.textContent!.length)
  await openDocument(b, id)
  await expect(paragraph(b, 600)).toBeVisible()

  /** a types 300 characters into page 15 while b types 300 into page 16, each about 15 a second. */
  const typeTogether = async () => {
    await paragraph(a, 300).click()
    await paragraph(b, 320).click()
    await timeKeystrokes(a)
    const words = 'order date is set by business day '.repeat(9).slice(0, 300)
    await Promise.all([a.keyboard.type(words, { delay: 66 }), b.keyboard.type(words, { delay: 66 })])
    return latencies(a)
  }
  /**
   * Backspace at the start of 10 of the paragraphs that get a thread (the 100th, 105th, …) joins each to the one above,
   * and Enter parts them again: with threads, each moves its thread. The caret is put there by the editor, as a click
   * on a highlight selects its words.
   */
  const breakAndJoin = async () => {
    await timeBreaks(a)
    for (let i = 0; i < 10; i++) {
      await a.evaluate((k) => {
        const e = (document.querySelector('.ProseMirror') as EditorEl).editor
        let n = 0
        let at = -1
        e.state.doc.descendants((node, pos) => {
          if (at < 0 && node.isText && node.text!.startsWith('문단') && n++ === k * 3) at = pos
        })
        e.chain().focus().setTextSelection(at).run()
      }, 100 + i * 5)
      await expect(body(a)).toBeFocused()
      await a.keyboard.press('Backspace')
      await a.waitForTimeout(150)
      await a.keyboard.press('Enter')
      await a.waitForTimeout(150)
    }
    return a.evaluate(() => (window as unknown as { breaks: number[] }).breaks)
  }

  const before = await typeTogether()
  const loadBefore = load()
  const breaksBefore = await breakAndJoin()
  const loadBreaksBefore = load()

  // 200 threads, each made as a person does: words selected, keymap.comment, a body, commentSubmit
  const ranges = await a.evaluate(() => {
    const out: { from: number; to: number }[] = []
    let n = 0
    ;(document.querySelector('.ProseMirror') as EditorEl).editor.state.doc.descendants((node, pos) => {
      if (node.isText && node.text!.startsWith('문단') && n++ % 3 === 0 && out.length < 200) out.push({ from: pos + 9, to: pos + 24 })
    })
    return out
  })
  expect(ranges).toHaveLength(200)
  const made = Date.now()
  for (const [i, r] of ranges.entries()) {
    await a.evaluate((r) => (document.querySelector('.ProseMirror') as EditorEl).editor.chain().focus().setTextSelection(r).run(), r)
    await expect(body(a)).toBeFocused() // the editor takes the focus a frame later
    await a.keyboard.press('Shift+F2')
    const draft = notes(a).getByRole('region', { name: '새 문서 댓글' })
    await draft.getByRole('textbox', { name: '새 댓글' }).fill(`확인 ${i + 1}`)
    await a.keyboard.press('ControlOrMeta+Enter')
    await expect(draft).toHaveCount(0)
  }
  console.log(`200 threads made in ${((Date.now() - made) / 1000).toFixed(0)} s`)
  await expect(a.getByRole('tab', { name: /^문서/ })).toHaveText('문서 200', { timeout: 10_000 })
  await expect(highlights(b)).toHaveCount(200, { timeout: 10_000 })
  await expect(notes(a).locator('.docnote')).toHaveCount(200)

  await a.reload()
  await a.getByRole('tab', { name: /^문서/ }).click()
  await expect(highlights(a)).toHaveCount(200)
  const saves: string[] = []
  a.on('request', (r) => {
    if (r.method() === 'PUT' && r.url().endsWith('/anchor')) saves.push(r.url())
  })
  const after = await typeTogether()
  const loadAfter = load()
  const savesTyping = saves.length

  const breaks = await breakAndJoin()
  const loadBreaks = load()
  expect(saves.length - savesTyping).toBe(20)
  await expect(highlights(a)).toHaveCount(200)
  await expect(highlights(b)).toHaveCount(200, { timeout: 10_000 })

  // 문서 from 정보: the click to the text, all 200 highlights and the panel's 200 threads on screen
  const opens: number[] = []
  for (let i = 0; i < 6; i++) {
    await a.getByRole('tab', { name: '정보' }).click()
    await expect(body(a)).toHaveCount(0)
    const ms = await a.evaluate(() => new Promise<number>((resolve) => {
      const t0 = performance.now()
      ;([...document.querySelectorAll('[role=tab]')].find((t) => t.textContent!.startsWith('문서')) as HTMLElement).click()
      const check = () => {
        const ids = new Set([...document.querySelectorAll('.ProseMirror [data-thread]')].map((e) => e.getAttribute('data-thread')))
        if (ids.size === 200 && document.querySelectorAll('.docnote').length === 200) requestAnimationFrame(() => resolve(performance.now() - t0))
        else requestAnimationFrame(check)
      }
      check()
    }))
    if (i > 0) opens.push(ms) // the first also loads the tab's code
  }
  // and the bell's way in: a new page on /items/{id}?tab=document, from navigation start
  await a.addInitScript(() => {
    const check = () => {
      const ids = new Set([...document.querySelectorAll('.ProseMirror [data-thread]')].map((e) => e.getAttribute('data-thread')))
      if (ids.size === 200 && document.querySelectorAll('.docnote').length === 200) {
        requestAnimationFrame(() => ((window as unknown as { drawn: number }).drawn = performance.now()))
      } else requestAnimationFrame(check)
    }
    requestAnimationFrame(check)
  })
  const loads: number[] = []
  for (let i = 0; i < 3; i++) {
    await a.goto(`/items/${id}?tab=document`)
    loads.push(await (await a.waitForFunction(() => (window as unknown as { drawn?: number }).drawn, null, { timeout: 10_000 })).jsonValue() as number)
  }
  const loadOpen = load()

  console.log(`document: ${chars} characters; ${cpus().length} cores`)
  console.log(`keystroke to paint, no threads: ${fmt(before)}; load ${loadBefore}`)
  console.log(`keystroke to paint, 200 threads: ${fmt(after)}; load ${loadAfter}; anchors saved while typing: ${savesTyping}`)
  console.log(`Backspace join / Enter, no threads: ${fmt(breaksBefore)}; load ${loadBreaksBefore}`)
  console.log(`Backspace join / Enter on a commented paragraph, 200 threads: ${fmt(breaks)}; load ${loadBreaks}; anchors saved: ${saves.length - savesTyping}`)
  console.log(`문서 tab open, 200 threads: ${opens.map((x) => x.toFixed(0)).join(', ')} ms; load ${loadOpen}`)
  console.log(`page load on 문서, 200 threads: ${loads.map((x) => x.toFixed(0)).join(', ')} ms`)
  expect(pct(after, 95)).toBeLessThan(50)
  expect(savesTyping).toBe(0)
  expect(Math.max(...opens)).toBeLessThan(1_000)
  await a.context().close()
  await b.context().close()
})
