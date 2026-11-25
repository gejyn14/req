import { cleanup, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '../api/http'
import type { ItemDto, Role, SessionUser } from '../api/types'
import { gridItem } from '../grid/testing'
import { LinksTab } from './LinksTab'
import { link, ref, TEST_META } from './testing'

/** A 프로그램 in 업무 3 that uses a 테이블 (CRUD CR). */
const PGM: ItemDto = gridItem(1, { type: 'PROGRAM', code: 'PGM-1', bizId: 3 })
const LINKS = [link(10, 'USES', ref(1, 'PROGRAM', 'PGM-1', { bizId: 3 }), ref(2, 'TABLE', 'TBL-2', { bizId: 3 }), { crud: 'CR' })]

const user = (role: Role, bizIds = [3]): SessionUser =>
  ({ id: 7, login: 'u', displayName: '사용자', role, roleLabel: role, bizIds, mustChangePassword: false })

function setup(me: SessionUser | null) {
  render(
    <MemoryRouter>
      <LinksTab item={PGM} links={LINKS} meta={TEST_META} projectId={1} me={me} onOpen={() => {}} />
    </MemoryRouter>,
  )
  return screen.getByRole('region', { name: '연결 편집' })
}

describe('LinksTab', () => {
  beforeEach(() => {
    vi.spyOn(api, 'get').mockReturnValue(new Promise(() => {})) // 연결 보기 stays loading: not what these tests look at
  })
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('who may edit the item adds and removes its links and sets their attributes', () => {
    const edit = setup(user('DEV'))
    expect(within(edit).getByRole('combobox', { name: '연결할 항목' })).toBeTruthy()
    expect(within(edit).getByRole('button', { name: '연결 추가' })).toBeTruthy()
    expect(within(edit).getByRole('button', { name: 'TBL-2 연결 삭제' })).toBeTruthy()
    expect(within(edit).getByRole('checkbox', { name: 'TBL-2 C' })).toBeTruthy()
  })

  it.each([
    ['a VIEWER', user('VIEWER')],
    ['a DEV outside the item\'s 업무', user('DEV', [9])],
    ['no one signed in', null],
  ])('%s sees the links and their attributes, and no control to change them', (_who, me) => {
    const edit = setup(me)
    const row = within(within(edit).getByRole('list', { name: '이 항목의 연결' })).getByRole('listitem')
    expect(within(row).getByText('TBL-2')).toBeTruthy()
    expect(within(row).getByText('사용 · CR')).toBeTruthy()
    expect(within(edit).queryAllByRole('combobox')).toEqual([])
    expect(within(edit).queryAllByRole('button')).toEqual([])
    expect(within(edit).queryAllByRole('checkbox')).toEqual([])
    expect(within(edit).queryAllByRole('textbox')).toEqual([])
  })
})
