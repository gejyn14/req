import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadMeta, resetMetaCache } from './meta'

afterEach(() => {
  vi.unstubAllGlobals()
  resetMetaCache()
})

describe('loadMeta', () => {
  it('fetches once and reuses the result', async () => {
    const fetchMock = vi.fn(
      async () => new Response(JSON.stringify({ itemTypes: [], linkTypes: [], roles: [], fieldTypes: [], build: 'x' }),
        { status: 200, headers: { 'content-type': 'application/json' } }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const a = await loadMeta()
    const b = await loadMeta()
    expect(a).toBe(b)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('does not cache a failure', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 500, headers: { 'content-type': 'application/json' } })))
    await expect(loadMeta()).rejects.toThrow()
    const ok = vi.fn(async () => new Response(JSON.stringify({ build: 'y' }), { status: 200, headers: { 'content-type': 'application/json' } }))
    vi.stubGlobal('fetch', ok)
    expect((await loadMeta()).build).toBe('y')
  })
})
