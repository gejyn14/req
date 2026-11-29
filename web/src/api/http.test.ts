import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError, api, checkSession, onSignedInAgain, sessionEnded, setRedirect, setSignInAgain } from './http'

function mockFetch(status: number, body: unknown) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })),
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
  setRedirect((p) => window.location.assign(p))
})

describe('api', () => {
  it('throws ApiError with status, code and message, and goes to /login on 401', async () => {
    const go = vi.fn()
    setRedirect(go)
    mockFetch(401, { code: 'UNAUTHENTICATED', message: '로그인이 필요합니다.' })
    await expect(api.get('/api/auth/me')).rejects.toMatchObject({ status: 401, code: 'UNAUTHENTICATED' })
    expect(go).toHaveBeenCalledWith('/login')
  })

  it('a 401 asks once to log in again, sends the waiting requests again after, and tells the socket', async () => {
    let answer: (ok: boolean) => void = () => {}
    const ask = vi.fn(() => new Promise<boolean>((r) => (answer = r)))
    setSignInAgain(ask)
    const reconnect = vi.fn()
    const off = onSignedInAgain(reconnect)
    const answers = [401, 401, 200, 200]
    vi.stubGlobal('fetch', vi.fn(async () => {
      const status = answers.shift()!
      return new Response(JSON.stringify(status === 401 ? { code: 'UNAUTHENTICATED' } : { ok: true }), { status, headers: { 'content-type': 'application/json' } })
    }))
    const a = api.put('/api/a', {})
    const b = api.put('/api/b', {})
    await vi.waitFor(() => expect(ask).toHaveBeenCalledTimes(1))
    answer(true)
    await expect(Promise.all([a, b])).resolves.toEqual([{ ok: true }, { ok: true }])
    expect(fetch).toHaveBeenCalledTimes(4)
    expect(reconnect).toHaveBeenCalledTimes(1)
    off()
    setSignInAgain(async () => false)
  })

  it('logging out of an ended session, or checking it, asks nobody', async () => {
    const ask = vi.fn(async () => true)
    setSignInAgain(ask)
    mockFetch(401, { code: 'UNAUTHENTICATED', message: '로그인이 필요합니다.' })
    await expect(api.post('/api/auth/logout')).rejects.toMatchObject({ status: 401 })
    await expect(checkSession()).rejects.toMatchObject({ status: 401 })
    expect(ask).not.toHaveBeenCalled()
    sessionEnded()
    expect(ask).toHaveBeenCalledTimes(1)
    setSignInAgain(async () => false)
  })

  it('does not redirect on a failed login', async () => {
    const go = vi.fn()
    setRedirect(go)
    mockFetch(401, { code: 'BAD_CREDENTIALS', message: '아이디 또는 비밀번호가 올바르지 않습니다.' })
    const err = await api.post('/api/auth/login', {}).catch((e) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect(go).not.toHaveBeenCalled()
  })

  it('goes to /password when a password change is required', async () => {
    const go = vi.fn()
    setRedirect(go)
    mockFetch(403, { code: 'PASSWORD_CHANGE_REQUIRED', message: '비밀번호를 변경해야 합니다.' })
    await expect(api.get('/api/x')).rejects.toMatchObject({ code: 'PASSWORD_CHANGE_REQUIRED' })
    expect(go).toHaveBeenCalledWith('/password')
  })

  it('keeps extra fields such as the lock time', async () => {
    mockFetch(423, { code: 'LOCKED', message: '잠겼습니다.', until: '2026-01-01T00:00:00Z' })
    const err = (await api.post('/api/auth/login', {}).catch((e) => e)) as ApiError
    expect(err.extra.until).toBe('2026-01-01T00:00:00Z')
  })

  it('a failure the server does not explain says what to do next: refresh after a read, try again after anything else', async () => {
    const said = (p: Promise<unknown>) => p.then(() => null, (e: ApiError) => e.message)
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>', { status: 502 })))
    expect(await said(api.get('/api/x'))).toBe('요청을 처리하지 못했습니다. 새로 고쳐 보세요.')
    expect(await said(api.post('/api/x'))).toBe('요청을 처리하지 못했습니다. 잠시 뒤 다시 해 보세요.')
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))))
    expect(await said(api.get('/api/x'))).toBe('서버에 연결할 수 없습니다. 새로 고쳐 보세요.')
    expect(await said(api.put('/api/x', {}))).toBe('서버에 연결할 수 없습니다. 잠시 뒤 다시 해 보세요.')
  })

  it('postFile turns a body that breaks off into a Korean ApiError, never the browser message', async () => {
    const res = new Response('x', { status: 200, headers: { 'content-disposition': "attachment; filename*=UTF-8''a.xlsx" } })
    vi.spyOn(res, 'blob').mockRejectedValue(new TypeError('network error'))
    vi.stubGlobal('fetch', vi.fn(async () => res))
    const err = await api.postFile('/api/projects/1/export', {}).catch((e) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect(err.message).toBe('내보내기 중 연결이 끊겼습니다. 다시 시도하세요.')
  })

  it('postFile gives the bytes and the Content-Disposition', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('abc', { status: 200, headers: { 'content-disposition': 'attachment; filename="a.xlsx"' } })))
    const r = await api.postFile('/api/projects/1/export', {})
    expect(await r.blob.text()).toBe('abc')
    expect(r.disposition).toBe('attachment; filename="a.xlsx"')
  })
})
