import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '../api/http'
import { BizProvider, useBiz } from './BizContext'

const BIZ = [{ id: 3, code: 'B6', name: '정산', active: true }, { id: 4, code: 'B7', name: '증거금', active: true }]

function Shown() {
  const { bizList, bizId, setBiz } = useBiz()
  return (
    <>
      <output>{bizList.length === 0 ? '' : bizId === null ? '전체' : String(bizId)}</output>
      <button type="button" onClick={() => setBiz(null)}>전체</button>
    </>
  )
}

const mount = (own?: number[]) => render(<BizProvider own={own}><Shown /></BizProvider>)
const shown = () => screen.getByRole('status').textContent

describe('BizProvider', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
      if (path === '/api/projects') return [{ id: 1, code: 'P', name: '원장' }]
      if (path === '/api/projects/1/biz') return BIZ
      throw new Error(`unexpected GET ${path}`)
    })
  })
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('starts a person who has one 업무 at it, until they choose another', async () => {
    mount([4])
    await waitFor(() => expect(shown()).toBe('4'))
    act(() => screen.getByRole('button', { name: '전체' }).click())
    expect(shown()).toBe('전체')
    cleanup()
    mount([4])
    await waitFor(() => expect(shown()).toBe('전체'))
  })

  it('starts at 전체 for a person with several 업무 or none', async () => {
    mount([3, 4])
    await waitFor(() => expect(shown()).toBe('전체'))
    cleanup()
    mount([])
    await waitFor(() => expect(shown()).toBe('전체'))
  })
})
