import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from '../api/http'
import type { Role, SessionUser } from '../api/types'
import { AuthProvider } from '../auth/AuthContext'
import { WriteButton } from './WriteButton'

const user = (role: Role, bizIds: number[] = []): SessionUser => ({
  id: 7, login: 'u', displayName: '사용자', role, roleLabel: role, bizIds, mustChangePassword: false, capabilities: [],
})

async function button(u: SessionUser) {
  const me = vi.spyOn(api, 'get').mockResolvedValue(structuredClone(u))
  render(<MemoryRouter><AuthProvider><WriteButton /><p>end</p></AuthProvider></MemoryRouter>)
  await waitFor(() => expect(me).toHaveBeenCalled())
  await screen.findByText('end')
  await new Promise((r) => setTimeout(r, 0))
  return screen.queryByRole('link', { name: '요구사항 쓰기' })
}

describe('WriteButton', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('a 현업 gets the primary 요구사항 쓰기', async () => {
    const b = await button(user('BUSINESS'))
    expect(b?.getAttribute('href')).toBe('/write')
    expect(b?.className).toBe('btn primary')
  })

  it('a BA with a 업무 and an admin get it plain; a BA without one, a developer and a viewer never see it', async () => {
    for (const [u, shown] of [
      [user('BA', [3]), true], [user('ADMIN'), true], [user('BA'), false], [user('DEV', [3]), false], [user('VIEWER', [3]), false],
    ] as const) {
      const b = await button(u)
      if (shown) expect(b?.className, u.role).toBe('btn')
      else expect(b, `${u.role} ${u.bizIds}`).toBeNull()
      cleanup()
      vi.restoreAllMocks()
    }
  })
})
