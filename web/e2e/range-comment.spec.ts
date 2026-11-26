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
