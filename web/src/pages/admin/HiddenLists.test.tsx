import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from '../../api/http'
import * as biz from '../../biz/BizContext'
import { resetMetaCache } from '../../meta'
import { TEST_META } from '../../panels/testing'
import { HiddenLists } from './HiddenLists'

describe('HiddenLists', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    resetMetaCache()
  })

  it('turns a list off and back on, keeps 현업 and BA 요구사항 on, and offers no 하위 목록', async () => {
    vi.spyOn(api, 'get').mockResolvedValue(TEST_META)
    const put = vi.spyOn(api, 'put').mockResolvedValue([])
    const reload = vi.fn().mockResolvedValue(undefined)
    const project = { id: 3, code: 'SWJ', name: '신원장', hiddenTypes: ['INTERFACE'] }
    vi.spyOn(biz, 'useBiz').mockReturnValue({ project, bizList: [], own: [], pick: null, setPick: () => {}, bizId: null, bizIn: null, newBiz: null, setBiz: () => {}, reload })
    render(<HiddenLists />)
    const unit = await screen.findByRole('checkbox', { name: '단위테스트 케이스' })
    expect(unit).toHaveProperty('checked', true)
    expect(screen.getByRole('checkbox', { name: '인터페이스' })).toHaveProperty('checked', false)
    expect(screen.getByRole('checkbox', { name: 'BA 요구사항' })).toHaveProperty('disabled', true)
    expect(screen.queryByRole('checkbox', { name: '화면 IO 항목' })).toBeNull()
    fireEvent.click(unit)
    await waitFor(() => expect(reload).toHaveBeenCalled())
    expect(put).toHaveBeenCalledWith('/api/admin/projects/3/hidden-types', { types: ['INTERFACE', 'UNIT_TEST'] })
    fireEvent.click(screen.getByRole('checkbox', { name: '인터페이스' }))
    await waitFor(() => expect(put).toHaveBeenLastCalledWith('/api/admin/projects/3/hidden-types', { types: [] }))
  })
})
