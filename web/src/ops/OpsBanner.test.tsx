import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '../api/http'
import { OPS_POLL_MS, OpsBanner, type OpsStatus } from './OpsBanner'

const disk: OpsStatus = {
  watched: true, checkedAt: 1, stale: false,
  problems: [{ check: 'disk_data', level: 'warn', message: '디스크 여유 공간이 적습니다: /var/lib/req (/) 3.1GB 남음 (9%)', since: 1 }],
}

describe('OpsBanner', () => {
  beforeEach(() => sessionStorage.clear())
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('shows the watcher\'s problems from /api/admin/ops-status', async () => {
    const get = vi.spyOn(api, 'get').mockResolvedValue(disk)
    render(<OpsBanner />)
    const banner = await screen.findByRole('alert')
    expect(get).toHaveBeenCalledWith('/api/admin/ops-status')
    expect(banner.textContent).toContain('서버 점검')
    expect(banner.textContent).toContain('경고 디스크 여유 공간이 적습니다')
    expect(banner.className).toBe('opsbanner')
  })

  it('shows nothing when there is no problem, no watcher, or the read fails', async () => {
    const get = vi.spyOn(api, 'get').mockResolvedValueOnce({ watched: true, checkedAt: 1, stale: false, problems: [] })
    render(<OpsBanner />)
    await act(async () => {})
    expect(screen.queryByRole('alert')).toBeNull()
    cleanup()
    get.mockRejectedValueOnce(new Error('403'))
    render(<OpsBanner />)
    await act(async () => {})
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('marks a 심각 problem, and closing hides it until the problems change', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const crit: OpsStatus = { ...disk, problems: [{ check: 'backup', level: 'crit', message: '마지막 백업이 2일 전입니다', since: 1 }] }
    const get = vi.spyOn(api, 'get').mockResolvedValue(crit)
    render(<OpsBanner />)
    const banner = await screen.findByRole('alert')
    expect(banner.className).toBe('opsbanner crit')
    expect(banner.textContent).toContain('심각 마지막 백업이 2일 전입니다')
    fireEvent.click(screen.getByRole('button', { name: '닫기' }))
    expect(screen.queryByRole('alert')).toBeNull()

    // the next read still has the same problem: it stays closed
    await act(async () => { await vi.advanceTimersByTimeAsync(OPS_POLL_MS) })
    expect(get).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('alert')).toBeNull()

    // a new problem shows it again
    get.mockResolvedValue({ ...crit, problems: [...crit.problems, ...disk.problems] })
    await act(async () => { await vi.advanceTimersByTimeAsync(OPS_POLL_MS) })
    expect((await screen.findByRole('alert')).textContent).toContain('디스크 여유 공간')
  })
})
