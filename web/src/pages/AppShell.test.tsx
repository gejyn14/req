import { cleanup, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from '../api/http'
import { resetMetaCache } from '../meta'
import { TEST_META } from '../panels/testing'
import { SideNav } from './AppShell'

describe('SideNav', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    resetMetaCache()
  })

  it('lists 프로세스명세서 under 산출물, after 화면 and before 프로그램, to its grid list', async () => {
    vi.spyOn(api, 'get').mockResolvedValue(TEST_META)
    render(<MemoryRouter><SideNav admin={false} /></MemoryRouter>)
    const group = (await screen.findByRole('heading', { name: '산출물' })).closest('section')!
    await within(group).findByRole('link', { name: '프로세스명세서' })
    expect(within(group).getAllByRole('link').map((l) => l.textContent))
      .toEqual(['엔터티', '화면', '프로세스명세서', '프로그램', '인터페이스', '테이블', '단위테스트 케이스', '논리 ERD', '물리 ERD'])
    expect(within(group).getByRole('link', { name: '프로세스명세서' }).getAttribute('href')).toBe('/lists/PROCESS')
  })

  it('opens 논리 ERD and 물리 ERD from 산출물', async () => {
    vi.spyOn(api, 'get').mockResolvedValue(TEST_META)
    render(<MemoryRouter><SideNav admin={false} /></MemoryRouter>)
    const group = (await screen.findByRole('heading', { name: '산출물' })).closest('section')!
    expect((await within(group).findByRole('link', { name: '논리 ERD' })).getAttribute('href')).toBe('/erd/logical')
    expect(within(group).getByRole('link', { name: '물리 ERD' }).getAttribute('href')).toBe('/erd/physical')
  })
})
