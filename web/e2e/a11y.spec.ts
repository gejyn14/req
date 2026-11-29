import { expect, test, type Browser, type Page } from '@playwright/test'
import { apiAs, loginAs, type ApiClient } from './support'

/**
 * WCAG AA in light mode on each role's screens at 1440×900, 1280×610 (an office screen) and 1093×500 (a laptop at 125%),
 * checked in the page itself (no axe: not an approved
 * package): text 4.5:1 (3:1 when large), a form field's edge 3:1 against what is behind it, every control named, every
 * table with headers. Disabled controls are exempt, as WCAG has it.
 */
test.describe.configure({ mode: 'serial' })
test.use({ viewport: { width: 1440, height: 900 } })

const t = Date.now()
const tag = String(t).slice(-6)
let ba1: ApiClient
let projectId: number
let screenId: number
let programId: number

test.beforeAll(async () => {
  ba1 = await apiAs('ba1')
  projectId = ((await ba1.get('/api/projects')) as { id: number }[])[0].id
  const made = async (type: string, values: Record<string, unknown>) => {
    const r = (await ba1.post(`/api/projects/${projectId}/batch`, { creates: [{ type, values }] })) as { createdIds: number[]; rejected: unknown[] }
    expect(r.rejected).toEqual([])
    return r.createdIds[0]
  }
  screenId = await made('SCREEN', { code: `AX${tag}`, name: `대비 점검 화면 ${tag}` })
  programId = await made('PROGRAM', { code: `PX${tag}`, name: `대비 점검 프로그램 ${tag}` })
  await ba1.post('/api/links', { type: 'USES', fromId: programId, toId: screenId, attrs: {} }).catch(() => {})
})

interface Findings {
  contrast: string[]
  fields: string[]
  tables: string[]
}

/** Runs in the page: what fails, each as one line. */
function check(): Findings {
  type Rgba = [number, number, number, number]
  const parse = (c: string): Rgba => {
    const m = c.match(/rgba?\(([^)]+)\)/)
    if (!m) return [0, 0, 0, 0]
    const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number)
    return [p[0], p[1], p[2], p.length > 3 ? p[3] : 1]
  }
  const over = (top: Rgba, under: Rgba): Rgba => {
    const a = top[3] + under[3] * (1 - top[3])
    if (a === 0) return [255, 255, 255, 1]
    return [0, 1, 2].map((i) => (top[i] * top[3] + under[i] * under[3] * (1 - top[3])) / a).concat(a) as Rgba
  }
  const lum = (c: Rgba) => {
    const [r, g, b] = c.slice(0, 3).map((v) => {
      const s = v / 255
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }
  const ratio = (a: Rgba, b: Rgba) => {
    const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p)
    return (x + 0.05) / (y + 0.05)
  }
  /** What is painted behind `el`: its own and its ancestors' backgrounds, over white. Null under a picture or gradient. */
  const behind = (el: Element | null): Rgba | null => {
    const layers: Rgba[] = []
    for (let e = el; e; e = e.parentElement) {
      const cs = getComputedStyle(e)
      if (cs.backgroundImage !== 'none') return null
      const c = parse(cs.backgroundColor)
      if (c[3] > 0) layers.push(c)
      if (c[3] >= 1) break
    }
    return layers.reduceRight<Rgba>((under, top) => over(top, under), [255, 255, 255, 1])
  }
  const shown = (el: Element) => {
    const r = el.getBoundingClientRect()
    if (r.width === 0 || r.height === 0 || r.bottom < 0 || r.top > innerHeight) return false
    for (let e: Element | null = el; e; e = e.parentElement) {
      const cs = getComputedStyle(e)
      if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) === 0) return false
      if (e.matches('.sr, .skip:not(:focus), .rtcatch')) return false
    }
    return true
  }
  const off = (el: Element) => !!el.closest(':disabled, [aria-disabled="true"], .ro')
  const where = (el: Element) => {
    const cls = typeof el.className === 'string' && el.className ? `.${el.className.trim().split(/\s+/).slice(0, 2).join('.')}` : ''
    return `${el.tagName.toLowerCase()}${cls}`
  }
  const contrast: string[] = []
  const seen = new Set<string>()
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const text = n.textContent?.trim()
    const el = n.parentElement
    if (!text || !el || !shown(el) || off(el)) continue
    const cs = getComputedStyle(el)
    const bg = behind(el)
    if (!bg) continue
    const fg = over(parse(cs.color), bg)
    const size = parseFloat(cs.fontSize)
    const large = size >= 24 || (size >= 18.66 && Number(cs.fontWeight) >= 700)
    const r = ratio(fg, bg)
    const need = large ? 3 : 4.5
    const key = `${where(el)} ${cs.color} on ${bg.map(Math.round).join(',')}`
    if (r < need && !seen.has(key)) {
      seen.add(key)
      contrast.push(`${r.toFixed(2)} < ${need}: ${where(el)} "${text.slice(0, 24)}" ${cs.color} on rgb(${bg.slice(0, 3).map(Math.round).join(',')})`)
    }
  }
  for (const el of document.querySelectorAll('input:not([type=hidden]):not([type=checkbox]):not([type=radio]), textarea, select')) {
    if (!shown(el) || off(el) || !(el as HTMLInputElement).placeholder) continue
    const ph = getComputedStyle(el, '::placeholder')
    const bg = behind(el)
    if (!bg) continue
    const r = ratio(over(parse(ph.color), bg), bg)
    if (r < 4.5) contrast.push(`${r.toFixed(2)} < 4.5: placeholder of ${where(el)} "${(el as HTMLInputElement).placeholder.slice(0, 24)}"`)
  }
  const fields: string[] = []
  for (const el of document.querySelectorAll('input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=file]), textarea, select, .rt:not(.ro)')) {
    if (!shown(el) || off(el) || (el as HTMLInputElement).readOnly || el.closest('.grid')) continue
    const cs = getComputedStyle(el)
    const page = behind(el.parentElement)
    const own = behind(el)
    if (!page || !own) continue
    const edge = over(parse(cs.borderBottomColor), page)
    const best = Math.max(parseFloat(cs.borderBottomWidth) > 0 ? ratio(edge, page) : 1, ratio(own, page))
    if (best < 3) {
      const key = `${where(el)} ${cs.borderBottomColor}`
      if (!seen.has(key)) {
        seen.add(key)
        fields.push(`${best.toFixed(2)} < 3: the edge of ${where(el)} ${el.getAttribute('aria-label') ?? ''} ${cs.borderBottomColor}`)
      }
    }
  }
  const tables: string[] = []
  for (const tb of document.querySelectorAll('table')) {
    if (!shown(tb)) continue
    const named = tb.querySelector('caption') || tb.getAttribute('aria-label') || tb.getAttribute('aria-labelledby')
    const heads = tb.querySelector('th, [role=columnheader], [role=rowheader]')
    if (!heads || !named) tables.push(`${where(tb)} ${named ? '' : 'has no name'}${heads ? '' : ' has no header cells'}`)
  }
  for (const g of document.querySelectorAll('[role=grid]')) {
    if (shown(g) && !g.querySelector('[role=columnheader]')) tables.push(`grid ${g.getAttribute('aria-label')} has no column headers`)
  }
  return { contrast, fields, tables }
}

const CONTROL = /^\s*- (button|link|textbox|searchbox|combobox|checkbox|radio|switch|tab|menuitem|menuitemcheckbox|option|slider|spinbutton|listbox|img)\s*(\[[^\]]*\])?\s*(:.*)?$/

/** Controls the accessibility tree has no name for, from Playwright's own snapshot. */
async function unnamed(page: Page): Promise<string[]> {
  const yaml = await page.locator('body').ariaSnapshot()
  return yaml.split('\n').filter((l) => CONTROL.test(l)).map((l) => l.trim())
}

const found: { where: string; what: string }[] = []

async function audit(page: Page, where: string) {
  await page.waitForLoadState('networkidle').catch(() => {})
  const f = await page.evaluate(check)
  for (const c of f.contrast) found.push({ where, what: `contrast ${c}` })
  for (const c of f.fields) found.push({ where, what: `field ${c}` })
  for (const c of f.tables) found.push({ where, what: `table ${c}` })
  for (const c of await unnamed(page)) found.push({ where, what: `no name: ${c}` })
}

type Size = { width: number; height: number }

async function asAt(browser: Browser, login: string, viewport: Size): Promise<Page> {
  const page = await (await browser.newContext({ viewport })).newPage()
  await loginAs(page, login)
  return page
}

async function live(page: Page, path: string) {
  await page.goto(path)
  if (path.startsWith('/lists/')) await expect(page.locator('section.listpage[data-live="true"]')).toBeVisible()
}

for (const size of [{ width: 1440, height: 900 }, { width: 1280, height: 610 }, { width: 1093, height: 500 }]) {
test(`at ${size.width}×${size.height} each role's screens hold AA contrast, name every control and give every table its headers`, async ({ browser }) => {
  test.setTimeout(240_000)
  found.length = 0
  const as = (b: Browser, login: string) => asAt(b, login, size)
  const biz = await as(browser, 'biz1')
  for (const p of ['/', '/write', '/lists/BIZ_REQ']) {
    await live(biz, p)
    await audit(biz, `현업 ${p}`)
  }
  await biz.context().close()

  const ba = await as(browser, 'ba1')
  for (const p of ['/', '/lists/SCREEN', `/items/${screenId}`, `/items/${screenId}?tab=links`, '/trace-matrix', '/trace-matrix?tab=gaps']) {
    await live(ba, p)
    await audit(ba, `BA ${p}`)
  }
  await ba.locator('.bell').getByRole('button', { name: /^알림/ }).click()
  await audit(ba, 'BA 알림')
  await ba.keyboard.press('Escape')
  // under 1200 px 의견 보내기 is in the menu on the name
  if (size.width < 1200) await ba.locator('header.top .whobtn').click()
  await (size.width < 1200 ? ba.getByRole('menuitem', { name: '의견 보내기' }) : ba.getByRole('button', { name: '의견 보내기' })).click()
  await audit(ba, 'BA 의견 보내기 dialog')
  await ba.keyboard.press('Escape')
  await live(ba, '/lists/SCREEN')
  await ba.getByRole('button', { name: '화면명 열 메뉴' }).click()
  await audit(ba, 'BA 열 메뉴')
  await ba.context().close()

  const dev = await as(browser, 'dev1')
  for (const p of ['/', `/items/${programId}/spec`]) {
    await live(dev, p)
    await audit(dev, `개발자 ${p}`)
  }
  await dev.context().close()

  const pm = await as(browser, 'pm1')
  for (const p of ['/status', '/status/weekly', '/baselines']) {
    await live(pm, p)
    await audit(pm, `PM ${p}`)
  }
  await pm.context().close()

  const admin = await as(browser, 'admin')
  for (const p of ['/admin/users', '/admin/templates', '/admin/project']) {
    await live(admin, p)
    await audit(admin, `관리 ${p}`)
  }
  await admin.context().close()

  const lines = found.map((f) => `${f.where}: ${f.what}`)
  if (process.env.A11Y_LOG) console.log(lines.join('\n'))
  expect(lines).toEqual([])
})
}
