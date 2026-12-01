import { expect, request, type APIRequestContext, type Locator, type Page } from '@playwright/test'

export const BASE_URL = `http://127.0.0.1:${process.env.E2E_PORT ?? '18080'}`
/** Password of every user DevSeed creates. */
export const SEED_PASSWORD = 'Passw0rd!e2e'

export async function loginAs(page: Page, login: string, password = SEED_PASSWORD): Promise<void> {
  await page.goto('/login')
  await page.getByLabel('아이디', { exact: true }).fill(login)
  await page.getByLabel('비밀번호').fill(password)
  await page.getByRole('button', { name: '로그인' }).click()
  await expect(page).not.toHaveURL(/\/login$/)
}

export interface ApiClient {
  get(path: string): Promise<unknown>
  post(path: string, body?: unknown): Promise<unknown>
  patch(path: string, body?: unknown): Promise<unknown>
  put(path: string, body?: unknown): Promise<unknown>
  del(path: string): Promise<unknown>
  createUser(u: { login: string; role: string; displayName?: string; department?: string }): Promise<{ login: string; tempPassword: string }>
}

/** An API client signed in as a seeded user; it sends the CSRF header like the SPA does. */
export async function apiAs(login: string, password = SEED_PASSWORD): Promise<ApiClient> {
  const ctx: APIRequestContext = await request.newContext({ baseURL: BASE_URL })
  await ctx.get('/actuator/health') // issues the XSRF-TOKEN cookie
  const send = async (method: 'get' | 'post' | 'patch' | 'put' | 'delete', path: string, body?: unknown) => {
    const state = await ctx.storageState()
    const token = state.cookies.find((c) => c.name === 'XSRF-TOKEN')?.value ?? ''
    const res = await ctx[method](path, { data: body, headers: { 'X-XSRF-TOKEN': token } })
    if (!res.ok()) throw new Error(`${method.toUpperCase()} ${path} -> ${res.status()} ${await res.text()}`)
    const type = res.headers()['content-type'] ?? ''
    return type.includes('json') ? res.json() : res.body()
  }
  await send('post', '/api/auth/login', { login, password })
  return {
    get: (p) => send('get', p),
    post: (p, b) => send('post', p, b ?? {}),
    patch: (p, b) => send('patch', p, b),
    put: (p, b) => send('put', p, b),
    del: (p) => send('delete', p),
    async createUser(u) {
      const r = (await send('post', '/api/admin/users', u)) as { login: string; tempPassword: string }
      return { login: r.login, tempPassword: r.tempPassword }
    },
  }
}

/**
 * At least two 현행 시스템 in the project: with fewer, lists, 정보 and the filters leave it out. DevSeed makes one and
 * other specs may add more, so a spec that reads it makes sure first.
 */
export async function ensureTwoSystems(projectId: number): Promise<void> {
  const admin = await apiAs('admin')
  const have = (await admin.get(`/api/projects/${projectId}/systems`)) as unknown[]
  for (let n = have.length; n < 2; n++) await admin.post(`/api/admin/projects/${projectId}/systems`, { name: `E2E 시스템 ${n + 1}` })
}

/** A column hidden by default (첨부, 댓글, 영향) shown from the menu of the header `from`. */
export async function showColumn(page: Page, from: string, label: string): Promise<void> {
  await page.getByRole('columnheader', { name: from, exact: true }).hover()
  await page.getByRole('button', { name: `${from} 열 메뉴` }).click()
  const menu = page.getByRole('menu', { name: `${from} 열` })
  await menu.getByRole('menuitem', { name: `${label} 표시` }).click()
  await expect(menu).toBeHidden()
}

/** The whole list's count from the list's 건수 ("수신 업무 1,680건 (전체 20,027건)", or "20,027건"). */
export function listTotal(count: string | null): number {
  const text = count ?? ''
  return Number((text.match(/전체 ([\d,]+)건/)?.[1] ?? text.match(/([\d,]+)건/)?.[1] ?? '').replace(/,/g, ''))
}

/** A list's 파일 menu item (엑셀 내보내기, 문서 내보내기, 문서로 보기, 엑셀 가져오기, 현행 분석 가져오기), the menu opened. */
export async function fileMenu(page: Page, item: string): Promise<Locator> {
  // the menu is opened on the list as loaded: its items are the ones the loaded list offers
  await expect(page.locator('section.listpage[data-live="true"]')).toBeVisible()
  await page.locator('header.listhead').getByRole('button', { name: '파일', exact: true }).click()
  return page.getByRole('menu', { name: '파일' }).getByRole('menuitem', { name: item, exact: true })
}

/** A list's 필터 menu item (내 요청, 영향확인 필요, AI 검토 전, 삭제된 항목, 기준선 비교), the menu opened on the loaded list. */
export async function filterMenu(page: Page, item: string): Promise<Locator> {
  await expect(page.locator('section.listpage[data-live="true"]')).toBeVisible()
  await page.locator('header.listhead').getByRole('button', { name: '필터', exact: true }).click()
  return page.getByRole('menu', { name: '필터' }).getByRole('menuitemcheckbox', { name: item, exact: true })
}
