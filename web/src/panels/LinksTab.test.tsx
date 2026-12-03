import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '../api/http'
import type { ResolvedLink } from '../api/links'
import type { ItemDto, SessionUser } from '../api/types'
import type { BizItem } from '../biz/BizContext'
import { gridItem, testUser } from '../grid/testing'
import { LinksTab } from './LinksTab'
import { rememberSeen } from './seen'
import type { LinkSuggestion } from './linkSuggest'
import { link, ref, TEST_META } from './testing'

/** A 프로그램 in 업무 3 that uses a 테이블 (CRUD CR). */
const PGM: ItemDto = gridItem(1, { type: 'PROGRAM', code: 'PGM-1', bizId: 3 })
const LINKS = [link(10, 'USES', ref(1, 'PROGRAM', 'PGM-1', { bizId: 3 }), ref(2, 'TABLE', 'TBL-2', { bizId: 3 }), { crud: 'CR' })]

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
    sessionStorage.clear()
    vi.spyOn(api, 'get').mockReturnValue(new Promise(() => {})) // 연결 보기 stays loading: not what these tests look at
  })
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('who may edit the item adds and removes its links and sets their attributes', () => {
    const edit = setup(testUser(7, 'DEV'))
    expect(within(edit).getByRole('combobox', { name: '연결할 항목' })).toBeTruthy()
    expect(within(edit).getByRole('button', { name: '연결 추가' })).toBeTruthy()
    expect(within(edit).getByRole('button', { name: 'TBL-2 연결 삭제' })).toBeTruthy()
    expect(within(edit).getByRole('checkbox', { name: 'TBL-2 C' })).toBeTruthy()
  })

  describe('연결 메모', () => {
    const BA: ItemDto = gridItem(30, { type: 'BA_REQ', code: 'REQ-B-30', bizId: 3 })
    const SCR: ItemDto = gridItem(31, { type: 'SCREEN', code: 'SCR-31', bizId: 3 })
    const NOTE = link(40, 'REQ_ITEM', ref(30, 'BA_REQ', 'REQ-B-30', { bizId: 3 }), ref(31, 'SCREEN', 'SCR-31', { bizId: 3 }), { note: '조회 조건을 바꾼다' })
    const mount = (item: ItemDto, me: SessionUser) => {
      render(
        <MemoryRouter>
          <LinksTab item={item} links={[NOTE]} meta={TEST_META} projectId={1} me={me} onOpen={() => {}} />
        </MemoryRouter>,
      )
    }

    it('a requirement and its 산출물 each show the note in a box of its own, and saving it sends every attribute of the link', async () => {
      const patch = vi.spyOn(api, 'patch').mockResolvedValue({})
      for (const [item, other] of [[BA, 'SCR-31'], [SCR, 'REQ-B-30']] as const) {
        mount(item, testUser(1, 'ADMIN'))
        const box = screen.getByRole('textbox', { name: `${other} 연결 메모` }) as HTMLInputElement
        expect(box.value).toBe('조회 조건을 바꾼다')
        fireEvent.change(box, { target: { value: '  입력 항목을 더한다 ' } })
        fireEvent.blur(box)
        await waitFor(() => expect(patch).toHaveBeenLastCalledWith('/api/links/40', { attrs: { note: '입력 항목을 더한다' } }))
        cleanup()
      }
    })

    it('a blank note is sent as no attribute, and 500 is the most the box takes', async () => {
      const patch = vi.spyOn(api, 'patch').mockResolvedValue({})
      mount(BA, testUser(1, 'ADMIN'))
      const box = screen.getByRole('textbox', { name: 'SCR-31 연결 메모' }) as HTMLInputElement
      expect(box.maxLength).toBe(500)
      fireEvent.change(box, { target: { value: '   ' } })
      fireEvent.keyDown(box, { key: 'Enter' })
      await waitFor(() => expect(patch).toHaveBeenCalledWith('/api/links/40', { attrs: {} }))
    })

    it('one who may not edit reads the note as text, with no box', () => {
      mount(BA, testUser(20, 'VIEWER'))
      expect(screen.queryByRole('textbox', { name: 'SCR-31 연결 메모' })).toBeNull()
      expect(screen.getByText('조회 조건을 바꾼다')).toBeTruthy()
    })
  })

  it('a linked 테이블 is shown on the 물리 ERD from its row, to anyone', () => {
    const edit = setup(testUser(20, 'VIEWER'))
    expect(within(edit).getByRole('link', { name: 'TBL-2 ERD에서 보기' }).getAttribute('href')).toBe('/erd/physical?focus=2')
  })

  it('a 현업 sees 삭제 only on the links they made; until that is known, on none', async () => {
    const req: ItemDto = gridItem(5, { type: 'BIZ_REQ', code: 'REQ-H-5', bizId: 3, createdBy: 8 })
    const links = [
      link(11, 'REFINES', ref(5, 'BIZ_REQ', 'REQ-H-5'), ref(6, 'BA_REQ', 'REQ-B-6')),
      link(12, 'GOAL_REQ', ref(4, 'GOAL', 'GOAL-4'), ref(5, 'BIZ_REQ', 'REQ-H-5')),
    ]
    let answer: (v: unknown) => void = () => {}
    const get = vi.spyOn(api, 'get').mockImplementation(((path: string) =>
      path === '/api/items/5/links/mine' ? new Promise<unknown>((r) => (answer = r)) : new Promise(() => {})) as typeof api.get)
    render(
      <MemoryRouter>
        <LinksTab item={req} links={links} meta={TEST_META} projectId={1} me={testUser(8, 'BUSINESS')} onOpen={() => {}} />
      </MemoryRouter>,
    )
    expect(screen.queryAllByRole('button', { name: /연결 삭제$/ })).toEqual([])
    await act(async () => answer({ ids: [12] }))
    expect(screen.getAllByRole('button', { name: /연결 삭제$/ }).map((b) => b.getAttribute('aria-label'))).toEqual(['GOAL-4 연결 삭제'])
    expect(screen.getByRole('button', { name: '연결 추가' })).toBeTruthy()
    expect(get).toHaveBeenCalledWith('/api/items/5/links/mine')
  })

  it('a BA is not asked which links they made', () => {
    const get = vi.spyOn(api, 'get').mockReturnValue(new Promise(() => {}))
    setup(testUser(7, 'BA', [3]))
    expect(get).not.toHaveBeenCalledWith('/api/items/1/links/mine')
    expect(screen.getByRole('button', { name: 'TBL-2 연결 삭제' })).toBeTruthy()
  })

  it.each([
    ['a VIEWER', testUser(7, 'VIEWER')],
    ['a DEV outside the item\'s 업무', testUser(7, 'DEV', [9])],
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

  describe('made from here in one step', () => {
    const made = (id: number, type: string, name: string) => gridItem(id, { type, code: `X-${id}`, name, bizId: 3 })
    function mount(item: ItemDto, me: SessionUser, created: ItemDto) {
      vi.spyOn(api, 'get').mockImplementation(((path: string) =>
        path.includes('/link-suggestions') ? Promise.resolve([]) : new Promise(() => {})) as typeof api.get)
      const post = vi.spyOn(api, 'post').mockImplementation((async (path: string) =>
        path === '/api/projects/1/batch' ? { batchId: 'b', createdIds: [created.id], rejected: [], changed: [created] } : {}) as typeof api.post)
      const onOpen = vi.fn()
      render(
        <MemoryRouter>
          <LinksTab item={item} links={[]} meta={TEST_META} projectId={1} me={me} onOpen={onOpen} />
        </MemoryRouter>,
      )
      return { post, onOpen }
    }

    it('BA 요구사항 만들기 on a 현업 요구사항 copies its name and 업무, links the two and opens the new one', async () => {
      const biz = gridItem(5, { type: 'BIZ_REQ', code: 'REQ-H-5', name: '증거금 한도 알림', bizId: 3, createdBy: 9 })
      const { post, onOpen } = mount(biz, testUser(7, 'BA', [3]), made(42, 'BA_REQ', '증거금 한도 알림'))
      fireEvent.click(screen.getByRole('button', { name: 'BA 요구사항 만들기' }))
      await waitFor(() => expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: 42, type: 'BA_REQ' })))
      expect(post.mock.calls).toEqual([
        ['/api/projects/1/batch', { creates: [{ type: 'BA_REQ', values: { name: '증거금 한도 알림', biz: 3 } }] }],
        ['/api/links', { type: 'REFINES', fromId: 5, toId: 42, attrs: {} }],
      ])
    })

    it('새 단위테스트 on a 프로그램 makes one that tests it', async () => {
      const { post, onOpen } = mount(PGM, testUser(8, 'DEV', [3]), made(43, 'UNIT_TEST', 'PGM-1 단위테스트'))
      fireEvent.click(screen.getByRole('button', { name: '새 단위테스트' }))
      await waitFor(() => expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: 43, type: 'UNIT_TEST' })))
      expect(post.mock.calls[1]).toEqual(['/api/links', { type: 'TESTS', fromId: 1, toId: 43, attrs: {} }])
    })

    it('one who may not make the other end is not offered it', () => {
      mount(gridItem(5, { type: 'BIZ_REQ', bizId: 3 }), testUser(9, 'BUSINESS', [4]), made(42, 'BA_REQ', ''))
      expect(screen.queryByRole('button', { name: 'BA 요구사항 만들기' })).toBeNull()
    })
  })

  it('on 산출물 (프로세스명세서), 새 프로세스명세서 makes one named as typed, in the item\'s 업무, links it and opens it', async () => {
    const ba: ItemDto = gridItem(20, { type: 'BA_REQ', code: 'REQ-B-20', name: '주문 접수 개선', bizId: 3 })
    vi.spyOn(api, 'get').mockImplementation(((path: string) =>
      path.includes('/link-suggestions') ? Promise.resolve([]) : new Promise(() => {})) as typeof api.get)
    const made = gridItem(41, { type: 'PROCESS', code: 'PRC-41', name: '주문 접수 처리', bizId: 3 })
    const post = vi.spyOn(api, 'post').mockImplementation((async (path: string) =>
      path === '/api/projects/1/batch' ? { batchId: 'b', createdIds: [41], rejected: [], changed: [made] } : {}) as typeof api.post)
    const onOpen = vi.fn()
    render(
      <MemoryRouter>
        <LinksTab item={ba} links={[]} meta={TEST_META} projectId={1} me={testUser(7, 'BA')} onOpen={onOpen} />
      </MemoryRouter>,
    )
    const kind = screen.getByRole('combobox', { name: '연결 종류' })
    fireEvent.change(kind, { target: { value: 'REQ_ITEM:out:SCREEN' } })
    expect(screen.queryByRole('button', { name: '새 화면' })).toBeNull()
    fireEvent.change(kind, { target: { value: 'REQ_ITEM:out:PROCESS' } })
    const create = screen.getByRole('button', { name: '새 프로세스명세서' }) as HTMLButtonElement
    expect(create.disabled).toBe(true)

    fireEvent.change(screen.getByRole('combobox', { name: '연결할 항목' }), { target: { value: ' 주문 접수 처리 ' } })
    fireEvent.click(create)
    await waitFor(() => expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: 41, type: 'PROCESS', code: 'PRC-41' })))
    expect(post.mock.calls).toEqual([
      ['/api/projects/1/batch', { creates: [{ type: 'PROCESS', values: { name: '주문 접수 처리', biz: 3 } }] }],
      ['/api/links', { type: 'REQ_ITEM', fromId: 20, toId: 41, attrs: {} }],
    ])
    expect((screen.getByRole('combobox', { name: '연결할 항목' }) as HTMLInputElement).value).toBe('')
  })

  it('when nothing matches, the list names the button that makes one here, or the list to add it in', async () => {
    const ba: ItemDto = gridItem(20, { type: 'BA_REQ', code: 'REQ-B-20', bizId: 3 })
    vi.spyOn(api, 'get').mockImplementation(((path: string) =>
      path.includes('/search?') ? Promise.resolve({ items: [], comments: [] })
        : path.includes('/link-suggestions') ? Promise.resolve([]) : new Promise(() => {})) as typeof api.get)
    render(
      <MemoryRouter>
        <LinksTab item={ba} links={[]} meta={TEST_META} projectId={1} me={testUser(7, 'BA', [3])} onOpen={() => {}} />
      </MemoryRouter>,
    )
    const kind = screen.getByRole('combobox', { name: '연결 종류' })
    fireEvent.change(kind, { target: { value: 'REQ_ITEM:out:PROCESS' } })
    fireEvent.change(screen.getByRole('combobox', { name: '연결할 항목' }), { target: { value: '없는 이름' } })
    expect(await screen.findByText('일치하는 항목이 없습니다. 새 프로세스명세서 버튼을 누르면 적은 이름으로 만들어 연결합니다.')).toBeTruthy()

    fireEvent.change(kind, { target: { value: 'REQ_ITEM:out:SCREEN' } })
    fireEvent.change(screen.getByRole('combobox', { name: '연결할 항목' }), { target: { value: '없는 이름' } })
    expect(await screen.findByText('일치하는 항목이 없습니다. 화면 목록에서 행을 추가한 뒤 연결하세요.')).toBeTruthy()
  })

  it('a 프로세스명세서 refused is not linked, and the reason shows', async () => {
    const ba: ItemDto = gridItem(20, { type: 'BA_REQ', code: 'REQ-B-20', bizId: 3 })
    const post = vi.spyOn(api, 'post').mockResolvedValue({
      batchId: 'b', createdIds: [null], changed: [], rejected: [{ createIndex: 0, itemId: null, field: null, code: 'FORBIDDEN', message: '이 업무에 만들 권한이 없습니다.' }],
    })
    const onOpen = vi.fn()
    render(
      <MemoryRouter>
        <LinksTab item={ba} links={[]} meta={TEST_META} projectId={1} me={testUser(7, 'BA')} onOpen={onOpen} />
      </MemoryRouter>,
    )
    fireEvent.change(screen.getByRole('combobox', { name: '연결 종류' }), { target: { value: 'REQ_ITEM:out:PROCESS' } })
    fireEvent.change(screen.getByRole('combobox', { name: '연결할 항목' }), { target: { value: '주문 접수 처리' } })
    fireEvent.click(screen.getByRole('button', { name: '새 프로세스명세서' }))
    expect((await screen.findByRole('alert')).textContent).toBe('이 업무에 만들 권한이 없습니다.')
    expect(post).toHaveBeenCalledTimes(1)
    expect(onOpen).not.toHaveBeenCalled()
  })

  describe('추천', () => {
    /** A BA 요구사항 in 업무 3, its link kind set to 산출물 (화면). */
    const BA: ItemDto = gridItem(20, { type: 'BA_REQ', code: 'REQ-B-20', name: '계좌 잔고 엑셀 다운로드', bizId: 3 })
    const BIZ: BizItem[] = [{ id: 3, code: 'B3', name: '수신 업무', active: true }, { id: 4, code: 'B4', name: '여신 업무', active: true }]
    const suggestion = (id: number, code: string, why: LinkSuggestion['why'], bizId = 3): LinkSuggestion =>
      ({ item: ref(id, 'SCREEN', code, { name: `${code} 화면`, bizId }), score: 0.5, why })
    const PATH = '/api/items/20/link-suggestions?type=REQ_ITEM&dir=out&other=SCREEN'

    /**
     * api.get answers the suggestions for 산출물 (화면) in turn (the last one again after), none for another link kind,
     * and leaves 연결 보기 loading.
     */
    function answer(...lists: LinkSuggestion[][]) {
      let n = 0
      return vi.spyOn(api, 'get').mockImplementation(((path: string) => {
        if (!path.includes('/link-suggestions')) return new Promise(() => {})
        return Promise.resolve(path === PATH ? lists[Math.min(n++, lists.length - 1)] : [])
      }) as typeof api.get)
    }

    function show(links: ResolvedLink[] = []) {
      const view = (l: ResolvedLink[]) => (
        <MemoryRouter>
          <LinksTab item={BA} links={l} meta={TEST_META} projectId={1} me={testUser(7, 'BA')} bizList={BIZ} onOpen={() => {}} />
        </MemoryRouter>
      )
      const r = render(view(links))
      fireEvent.change(screen.getByRole('combobox', { name: '연결 종류' }), { target: { value: 'REQ_ITEM:out:SCREEN' } })
      return { rerender: (l: ResolvedLink[]) => r.rerender(view(l)) }
    }

    it('lists the likely other ends with code, name, type, 업무 and why, and the search box stays', async () => {
      const get = answer([suggestion(5, 'SCR-5', ['NAME', 'SAME_BIZ']), suggestion(6, 'SCR-6', ['NEIGHBOUR'], 4)])
      show()
      const rows = within(await screen.findByRole('list', { name: '추천 항목' })).getAllByRole('listitem')
      expect(get).toHaveBeenCalledWith(PATH)
      expect(rows.map((r) => r.textContent)).toEqual([
        '화면SCR-5SCR-5 화면수신 업무 · 이름이 비슷함 · 같은 업무연결',
        '화면SCR-6SCR-6 화면여신 업무 · 이어진 항목과 연결됨연결',
      ])
      expect(screen.getByRole('combobox', { name: '연결할 항목' })).toBeTruthy()
      expect(screen.getByRole('button', { name: '연결 추가' })).toBeTruthy()
    })

    it('one click links the suggestion, which leaves the list, and the list is asked again when the links change', async () => {
      const get = answer([suggestion(5, 'SCR-5', ['NAME']), suggestion(6, 'SCR-6', ['NAME'])], [suggestion(6, 'SCR-6', ['NAME']), suggestion(7, 'SCR-7', ['NAME'])])
      const post = vi.spyOn(api, 'post').mockResolvedValue({})
      const { rerender } = show()
      fireEvent.click(await screen.findByRole('button', { name: 'SCR-5 연결' }))
      expect(post).toHaveBeenCalledWith('/api/links', { type: 'REQ_ITEM', fromId: 20, toId: 5, attrs: {} })
      await waitFor(() => expect(screen.queryByRole('button', { name: 'SCR-5 연결' })).toBeNull())
      expect(screen.getByRole('button', { name: 'SCR-6 연결' })).toBeTruthy()

      const asked = get.mock.calls.filter(([p]) => p === PATH).length
      await act(async () => rerender([link(30, 'REQ_ITEM', ref(20, 'BA_REQ', 'REQ-B-20'), ref(5, 'SCREEN', 'SCR-5'))]))
      expect(await screen.findByRole('button', { name: 'SCR-7 연결' })).toBeTruthy()
      expect(get.mock.calls.filter(([p]) => p === PATH).length).toBe(asked + 1)
      expect(screen.queryByRole('button', { name: 'SCR-5 연결' })).toBeNull()
    })

    it('the item\'s own links come before 연결 추가 and 추천', async () => {
      answer([suggestion(5, 'SCR-5', ['NAME'])])
      show([link(30, 'REQ_ITEM', ref(20, 'BA_REQ', 'REQ-B-20'), ref(9, 'SCREEN', 'SCR-9'))])
      const own = screen.getByRole('list', { name: '이 항목의 연결' })
      const add = screen.getByRole('combobox', { name: '연결 종류' })
      const suggested = await screen.findByRole('region', { name: '추천' })
      expect(own.compareDocumentPosition(add) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      expect(own.compareDocumentPosition(suggested) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    })

    it('추천 shows three, and 더 보기 the rest', async () => {
      answer([5, 6, 7, 8, 9].map((id) => suggestion(id, `SCR-${id}`, ['NAME'])))
      show()
      const list = await screen.findByRole('list', { name: '추천 항목' })
      expect(within(list).getAllByRole('listitem')).toHaveLength(3)
      fireEvent.click(screen.getByRole('button', { name: '더 보기 (2)' }))
      expect(within(list).getAllByRole('listitem')).toHaveLength(5)
      expect(screen.queryByRole('button', { name: /더 보기/ })).toBeNull()
    })

    it('the item seen just before leads 추천 when it fits the link, once', async () => {
      rememberSeen(ref(9, 'SCREEN', 'SCR-9', { name: '잔고 조회', bizId: 3 }))
      rememberSeen(ref(20, 'BA_REQ', 'REQ-B-20'))
      answer([suggestion(5, 'SCR-5', ['NAME']), suggestion(9, 'SCR-9', ['SAME_BIZ'])])
      show()
      const rows = within(await screen.findByRole('list', { name: '추천 항목' })).getAllByRole('listitem')
      expect(rows.map((r) => r.querySelector('.tcode')?.textContent)).toEqual(['SCR-9', 'SCR-5'])
      expect(rows[0].textContent).toContain('방금 본 항목')
    })

    it('a link refused stays suggested, with the reason', async () => {
      answer([suggestion(5, 'SCR-5', ['NAME'])])
      vi.spyOn(api, 'post').mockRejectedValue(new Error('연결할 수 없습니다.'))
      show()
      fireEvent.click(await screen.findByRole('button', { name: 'SCR-5 연결' }))
      expect(await screen.findByRole('alert')).toBeTruthy()
      expect(screen.getByRole('button', { name: 'SCR-5 연결' })).toBeTruthy()
    })

    it('an item a body mentions comes first, because of the mention', async () => {
      answer([suggestion(8, 'SCR-8', ['MENTION']), suggestion(5, 'SCR-5', ['NAME'])])
      show()
      const rows = within(await screen.findByRole('list', { name: '추천 항목' })).getAllByRole('listitem')
      expect(rows.map((r) => r.textContent)).toEqual(['화면SCR-8SCR-8 화면수신 업무 · 본문에서 언급연결', '화면SCR-5SCR-5 화면수신 업무 · 이름이 비슷함연결'])
    })

    it('with nothing to suggest it says so and points to the search', async () => {
      answer([])
      show()
      expect(await screen.findByText('추천할 항목이 없습니다. 위에서 코드나 이름으로 찾으세요.')).toBeTruthy()
    })

    it('one who may not edit the item is not asked for suggestions', () => {
      const get = answer([suggestion(5, 'SCR-5', ['NAME'])])
      render(
        <MemoryRouter>
          <LinksTab item={BA} links={[]} meta={TEST_META} projectId={1} me={testUser(7, 'VIEWER')} bizList={BIZ} onOpen={() => {}} />
        </MemoryRouter>,
      )
      expect(screen.queryByRole('region', { name: '추천' })).toBeNull()
      expect(get.mock.calls.some(([p]) => String(p).includes('/link-suggestions'))).toBe(false)
    })
  })

  describe('언급', () => {
    const SCR = gridItem(21, { type: 'SCREEN', code: 'SCR-21', name: '로그인 화면', bizId: 3 })
    const BA = ref(20, 'BA_REQ', 'REQ-B-20', { name: '로그인 개선', status: '작성중' })
    const PGM = ref(30, 'PROGRAM', 'PGM-30', { name: '로그인 처리', status: '개발중' })

    function shown(view: { mentions: unknown[]; mentionedBy: unknown[] }) {
      const get = vi.spyOn(api, 'get').mockImplementation(((path: string) =>
        path === '/api/items/21/mentions' ? Promise.resolve(view) : new Promise(() => {})) as typeof api.get)
      const onOpen = vi.fn()
      render(
        <MemoryRouter>
          <LinksTab item={SCR} links={[]} meta={TEST_META} projectId={1} me={testUser(7, 'VIEWER')} onOpen={onOpen} />
        </MemoryRouter>,
      )
      return { get, onOpen }
    }

    it('shows what the body mentions and where the item is mentioned, with code, name, status and the field; a click opens it', async () => {
      const { onOpen } = shown({
        mentions: [{ item: PGM, field: 'body', fieldLabel: '화면 설명' }],
        mentionedBy: [{ item: BA, field: 'body', fieldLabel: '요구 내용' }],
      })
      const by = await screen.findByRole('list', { name: '언급된 곳' })
      expect(within(by).getByRole('listitem').textContent).toBe('BA 요구사항REQ-B-20로그인 개선작성중요구 내용')
      const mine = screen.getByRole('list', { name: '본문에서 언급' })
      expect(within(mine).getByRole('listitem').textContent).toBe('프로그램PGM-30로그인 처리개발중화면 설명')
      fireEvent.click(within(by).getByRole('button', { name: /REQ-B-20/ }))
      expect(onOpen).toHaveBeenCalledWith(BA)
    })

    it('says nothing when no body mentions the item and it mentions none', async () => {
      const { get } = shown({ mentions: [], mentionedBy: [] })
      await waitFor(() => expect(get).toHaveBeenCalledWith('/api/items/21/mentions'))
      expect(screen.queryByRole('list', { name: '언급된 곳' })).toBeNull()
      expect(screen.queryByRole('list', { name: '본문에서 언급' })).toBeNull()
    })
  })
})

