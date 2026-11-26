import { expect, request, type APIRequestContext, type Page } from '@playwright/test'

export const BASE_URL = `http://127.0.0.1:${process.env.E2E_PORT ?? '18080'}`
/** Password of every user DevSeed creates. */
export const SEED_PASSWORD = 'Passw0rd!e2e'

export async function loginAs(page: Page, login: string, password = SEED_PASSWORD): Promise<void> {
  await page.goto('/login')
  await page.getByLabel('아이디').fill(login)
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
