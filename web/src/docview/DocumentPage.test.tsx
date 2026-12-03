import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '../api/http'
import type { FieldDef, ItemDto, ListPayload, ResolvedTemplate } from '../api/types'
import { AuthProvider } from '../auth/AuthContext'
import type { BaselineList } from '../baseline/api'
import { BizProvider } from '../biz/BizContext'
import { DEFAULT_VIEW, type ViewState } from '../grid/viewModel'
import * as lookups from '../lookups'
import * as metaModule from '../meta'
import { TEST_META } from '../panels/testing'
import { platform } from '../platform'
import type { PrintTemplate } from './api'
import { DocumentPage } from './DocumentPage'

const BD = 3
const item = (id: number, code: string, name: string, over: Partial<ItemDto> = {}): ItemDto => ({
  id, type: 'BA_REQ', code, name, bizId: BD, systemId: null, origin: 'CURRENT', ownerId: null, ownerIds: [], status: '작성중', parentId: null,
  sortKey: String(id).padStart(4, '0'), fields: {}, version: 1, createdBy: 1, updatedBy: 1, updatedAt: '2026-11-24T00:00:00Z', ...over,
})
const field = (key: string, label: string, type: FieldDef['type'], choices?: string[]): FieldDef =>
  ({ key, label, type, options: choices ? { choices } : {}, required: false, bizId: null })
const rich = (text: string) => ({ doc: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] }, text })
const TEMPLATE: ResolvedTemplate = {
  type: 'BA_REQ', version: 1, statuses: ['작성중', '확정'],
  fields: [field('content', '요구사항', 'RICH_TEXT'), field('acceptance', '완료 기준', 'LONG_TEXT'), field('priority', '우선순위', 'SELECT', ['상', '중', '하'])],
}
const screenEnd = { id: 50, type: 'SCREEN', code: 'SCR-50', name: '한도 화면', origin: 'CURRENT', status: '작성중', bizId: BD }
const LIMIT = item(1, 'REQ-B-1', '한도 조회', { fields: { content: rich('등급별 한도를 조회한다'), acceptance: '한도가\n보인다', priority: '상' } })
const ORDER = item(2, 'REQ-B-2', '주문 등록', { fields: { priority: '하' } })
const MARGIN = item(3, 'REQ-B-3', '증거금 계산', { fields: { priority: '중' } })
const PRINT: PrintTemplate = {
  titleFormat: '{목록} 정의서 ({기준선})', company: 'OO증권 IT기획부', header: '대외비', footer: '{프로젝트} · {날짜}',
  logo: { id: 9, fileName: 'logo.png' }, updatedAt: '2026-11-28T00:00:00Z',
}
const DESIGN = {
  id: 7, name: '설계 확정 1차', stage: { id: 2, name: '설계 확정' }, biz: null, createdBy: { id: 1, name: '관리자' }, createdAt: '2026-11-20T00:00:00Z',
  itemCount: 2, linkCount: 0, documentCount: 0,
}
const label = (i: ItemDto) => ({ id: i.id, type: i.type, code: i.code, name: i.name, origin: i.origin, status: i.status, bizId: i.bizId })

let items: ItemDto[] = []
const asked: string[] = []

function payload(): ListPayload {
  return {
    templateVersion: 1, items, links: [{ id: 90, type: 'REQ_ITEM', fromId: 1, toId: 50, attrs: {} }], ends: [...items.map(label), screenEnd],
    commentCounts: {}, attachmentCounts: {}, impactCounts: {},
  }
}

function view(v: Partial<ViewState>) {
  localStorage.setItem('req.view.BA_REQ', JSON.stringify({ viewId: null, view: { ...DEFAULT_VIEW, ...v } }))
}

function open(path: string) {
  render(
    <MemoryRouter initialEntries={[path]}>
      <AuthProvider>
        <BizProvider>
          <Routes>
            <Route path="/lists/:type/document" element={<DocumentPage />} />
          </Routes>
        </BizProvider>
      </AuthProvider>
    </MemoryRouter>,
  )
}

describe('DocumentPage', () => {
  beforeAll(() => {
    const rect = { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON: () => ({}) }
    Range.prototype.getClientRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] }) as unknown as DOMRectList
    Range.prototype.getBoundingClientRect = () => rect as DOMRect
    Element.prototype.scrollIntoView = () => {}
  })
  beforeEach(() => {
    items = [LIMIT, ORDER, MARGIN]
    asked.length = 0
    vi.spyOn(metaModule, 'loadMeta').mockResolvedValue(TEST_META)
    vi.spyOn(lookups, 'loadUsers').mockResolvedValue([])
    vi.spyOn(lookups, 'loadSystems').mockResolvedValue([])
    vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
      const url = new URL(path, 'http://x')
      asked.push(url.pathname)
      switch (url.pathname) {
        case '/api/auth/me':
          return { id: 5, login: 'ba1', displayName: '김비에이', role: 'BA', roleLabel: 'BA', bizIds: [BD], mustChangePassword: false, capabilities: [] }
        case '/api/projects': return [{ id: 1, code: 'SWJ', name: '신원장' }]
        case '/api/projects/1/biz': return [{ id: BD, code: 'BD', name: '증거금', active: true }]
        case '/api/projects/1/items': return payload()
        case '/api/projects/1/templates/BA_REQ':
        case '/api/projects/1/baselines/7/templates/BA_REQ': return structuredClone(TEMPLATE)
        case '/api/projects/1/print-template': return PRINT
        case '/api/projects/1/baselines': return [DESIGN]
        case '/api/projects/1/baselines/7/items': {
          const then = { ...LIMIT, name: '한도 조회(그때)', fields: { priority: '상' } }
          return {
            baseline: DESIGN, items: [then, MARGIN], links: [], ends: [], outside: [], refs: [], names: { biz: { [BD]: '증거금' }, systems: {}, users: {} },
          } satisfies BaselineList
        }
      }
      throw new Error(`unexpected GET ${path}`)
    })
  })
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    localStorage.clear()
    lookups.resetLookups()
    metaModule.resetMetaCache()
  })

  it('reads the list under its view: its filter and sort, the view\'s columns in order, the body and the links as chips', async () => {
    view({
      sort: [{ key: 'name', dir: 'desc' }], filters: [{ key: 'fields.priority', op: 'in', value: ['상', '하'] }],
      columns: [{ key: 'fields.priority', width: 110, hidden: false }, { key: 'biz', width: 90, hidden: true }, { key: 'owner', width: 90, hidden: true }],
    })
    open('/lists/BA_REQ/document')
    const toc = await screen.findByRole('navigation', { name: '목차' })
    expect(within(toc).getAllByRole('link').map((a) => a.textContent)).toEqual(['REQ-B-1 한도 조회', 'REQ-B-2 주문 등록'])
    expect(screen.getByLabelText('건수').textContent).toBe('2건')
    expect(screen.queryByRole('region', { name: 'REQ-B-3 증거금 계산' })).toBeNull()

    const limit = screen.getByRole('region', { name: 'REQ-B-1 한도 조회' })
    await waitFor(() => expect(limit.textContent).toContain('등급별 한도를 조회한다'))
    const table = within(limit).getByRole('table', { name: 'REQ-B-1 BA 요구사항 항목' })
    expect(within(table).getAllByRole('rowheader').map((th) => th.textContent)).toEqual(['우선순위', '상태', '완료 기준'])
    expect(table.textContent).toContain('한도가\n보인다')
    const links = within(limit).getByRole('definition')
    expect(within(links).getByRole('link', { name: 'SCR-50' }).getAttribute('href')).toBe('/items/50')

    const cover = screen.getByRole('region', { name: '표지' })
    expect(within(cover).getByRole('heading').textContent).toBe('BA 요구사항 정의서')
    expect(cover.textContent).toContain('OO증권 IT기획부')
    expect(cover.textContent).toContain('없음 (지금 내용)')
    expect(within(cover).getByRole('img', { name: '로고' }).getAttribute('src')).toBe('/api/attachments/9')
    expect(document.querySelector('.dochead')?.textContent).toBe('대외비')
    expect(document.querySelector('.docfoot')?.textContent).toMatch(/^신원장 · \d{4}-\d{2}-\d{2}$/)
    expect(screen.getByRole('link', { name: '목록으로' }).getAttribute('href')).toBe('/lists/BA_REQ')

    const print = vi.spyOn(platform, 'print').mockImplementation(() => {})
    fireEvent.click(screen.getByRole('button', { name: '인쇄' }))
    expect(print).toHaveBeenCalled()
  })

  it('reads a 기준선\'s frozen copy instead, marked as of it on the page, the cover and every page\'s header', async () => {
    open('/lists/BA_REQ/document?baseline=7')
    await screen.findByRole('region', { name: 'REQ-B-1 한도 조회(그때)' })
    expect(screen.getByRole('status').textContent).toContain('기준선 설계 확정 1차 기준')
    expect(within(screen.getByRole('region', { name: '표지' })).getByRole('heading').textContent).toBe('BA 요구사항 정의서 (설계 확정 1차)')
    expect(document.querySelector('.dochead')?.textContent).toContain('기준선 설계 확정 1차 기준')
    expect(screen.queryByRole('region', { name: 'REQ-B-2 주문 등록' })).toBeNull()
    expect(asked).not.toContain('/api/projects/1/items')
    expect((screen.getByRole('combobox', { name: '기준선' }) as HTMLSelectElement).value).toBe('7')
  })

  it('pages a long list and says how many of how many it shows', async () => {
    items = Array.from({ length: 120 }, (_, i) => item(i + 1, `REQ-B-${i + 1}`, `요구사항 ${i + 1}`))
    open('/lists/BA_REQ/document?size=50')
    await screen.findByRole('region', { name: 'REQ-B-1 요구사항 1' })
    expect(screen.getByLabelText('건수').textContent).toBe('전체 120건 중 1~50번째')
    expect(within(screen.getByRole('navigation', { name: '목차' })).getAllByRole('listitem')).toHaveLength(50)
    fireEvent.click(screen.getByRole('button', { name: '다음' }))
    await screen.findByRole('region', { name: 'REQ-B-51 요구사항 51' })
    expect(screen.getByLabelText('건수').textContent).toBe('전체 120건 중 51~100번째')
    expect(screen.queryByRole('region', { name: 'REQ-B-1 요구사항 1' })).toBeNull()
  })
})
