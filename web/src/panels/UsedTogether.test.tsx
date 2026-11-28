import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from '../api/http'
import type { ItemRef } from '../api/types'
import { TEST_META } from './testing'
import { UsedTogether } from './UsedTogether'

const ref = (id: number, type: string, code: string, name: string) =>
  ({ id, type, code, name, origin: 'CURRENT', status: null, bizId: 1 }) as unknown as ItemRef

describe('UsedTogether', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('offers what the linked 화면 uses, all picked, and links the ones still picked in one go', async () => {
    const get = vi.spyOn(api, 'get')
      .mockResolvedValueOnce([
        { item: ref(11, 'PROGRAM', 'PGM01', '해지 이자 계산'), via: 'SCR01' },
        { item: ref(12, 'TABLE', 'TB01', '예금 계좌'), via: 'SCR01' },
      ])
      .mockResolvedValue([])
    const post = vi.spyOn(api, 'post').mockResolvedValue({ linked: 1 })
    render(<UsedTogether itemId={7} projectId={3} meta={TEST_META} again="" />)
    expect(await screen.findByRole('region', { name: '같이 이을 산출물' })).toBeTruthy()
    expect(get).toHaveBeenCalledWith('/api/items/7/links/used')
    expect(screen.getAllByText('SCR01에서 사용')).toHaveLength(2)
    fireEvent.click(screen.getByRole('checkbox', { name: 'TB01 고르기' }))
    fireEvent.click(screen.getByRole('button', { name: '고른 1건 잇기' }))
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/projects/3/gaps/link', { reqId: 7, itemIds: [11] }))
    await waitFor(() => expect(screen.queryByRole('region', { name: '같이 이을 산출물' })).toBeNull())
  })

  it('shows nothing when the linked 산출물 use nothing more', async () => {
    const get = vi.spyOn(api, 'get').mockResolvedValue([])
    const { container } = render(<UsedTogether itemId={7} projectId={3} meta={TEST_META} again="" />)
    await waitFor(() => expect(get).toHaveBeenCalled())
    expect(container.textContent).toBe('')
  })
})
