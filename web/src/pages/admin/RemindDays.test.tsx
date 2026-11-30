import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from '../../api/http'
import * as biz from '../../biz/BizContext'
import { RemindDays } from './RemindDays'

describe('RemindDays', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  const mount = (remindDays?: number) => {
    const put = vi.spyOn(api, 'put').mockResolvedValue({ days: 7 })
    const reload = vi.fn().mockResolvedValue(undefined)
    const project = { id: 3, code: 'SWJ', name: '신원장', remindDays }
    vi.spyOn(biz, 'useBiz').mockReturnValue({ project, bizList: [], own: [], pick: null, setPick: () => {}, bizId: null, bizIn: null, newBiz: null, setBiz: () => {}, reload })
    render(<RemindDays />)
    return { put, reload }
  }

  it('shows the project days and saves a new number when the box is left', async () => {
    const { put, reload } = mount(5)
    const box = screen.getByRole('spinbutton', { name: '다시 알림 일수' })
    expect(box).toHaveProperty('value', '5')
    fireEvent.change(box, { target: { value: '7' } })
    fireEvent.blur(box)
    await waitFor(() => expect(reload).toHaveBeenCalled())
    expect(put).toHaveBeenCalledWith('/api/admin/projects/3/remind-days', { days: 7 })
    expect(await screen.findByText('저장됨')).toBeTruthy()
  })

  it('shows 3 when the server sent none, takes 0 as off, and refuses a number the server would', async () => {
    const { put } = mount(undefined)
    const box = screen.getByRole('spinbutton', { name: '다시 알림 일수' })
    expect(box).toHaveProperty('value', '3')
    fireEvent.change(box, { target: { value: '91' } })
    fireEvent.blur(box)
    expect((await screen.findByRole('alert')).textContent).toContain('0에서 90')
    expect(put).not.toHaveBeenCalled()
    fireEvent.change(box, { target: { value: '0' } })
    fireEvent.blur(box)
    await waitFor(() => expect(put).toHaveBeenCalledWith('/api/admin/projects/3/remind-days', { days: 0 }))
  })
})
