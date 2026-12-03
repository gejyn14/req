import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import * as encoding from 'lib0/encoding'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { api } from '../api/http'
import type { ItemDto, ResolvedTemplate } from '../api/types'
import { BizProvider } from '../biz/BizContext'
import { Drawing, newElement, type Draft } from '../drawing/model'
import { resetLookups } from '../lookups'
import { resetMetaCache } from '../meta'
import { TEST_META } from '../panels/testing'
import type { BaselineDiff, BaselineList } from './api'
import { BaselineDocumentPage, keptDocument } from './BaselineDocumentPage'

beforeAll(() => {
  const rect = { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON: () => ({}) }
  Range.prototype.getClientRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] }) as unknown as DOMRectList
  Range.prototype.getBoundingClientRect = () => rect as DOMRect
  document.elementFromPoint = () => null
})

const SCREEN: ItemDto = {
  id: 5, type: 'SCREEN', code: 'SCR-0005', name: '주문 화면', bizId: 3, systemId: null, origin: 'NEW', ownerId: null, ownerIds: [], status: '작성중',
  parentId: null, sortKey: 'a', fields: {}, version: 1, createdBy: 1, updatedBy: 1, updatedAt: '2026-11-26T00:00:00Z',
}
const IO: ItemDto = { ...SCREEN, id: 11, type: 'SCREEN_IO', code: 'SIO-11', name: '주문번호', status: null, parentId: 5, sortKey: 'b', fields: { io: '입력' } }
const BASELINE = {
  id: 7, name: '현행 기준선', stage: { id: 1, name: '현행 확정' }, biz: null, createdBy: { id: 1, name: '관리자' }, createdAt: '2026-11-25T00:00:00Z',
  itemCount: 2, linkCount: 0, documentCount: 1,
}
const NAMES = { biz: { 3: '증거금' }, systems: {}, users: {} }
const TEMPLATE: ResolvedTemplate = { type: 'SCREEN_IO', version: 1, statuses: [], fields: [] }

/** The 화면's document as kept: a paragraph and the drawing block, a button and the IO row's input on the drawing. */
function kept(): Uint8Array[] {
  const doc = new Y.Doc()
  const p = new Y.XmlElement('paragraph')
  p.insert(0, [new Y.XmlText('주문을 등록한다.')])
  doc.getXmlFragment('default').insert(0, [p, new Y.XmlElement('screenDrawing')])
  const first = Y.encodeStateAsUpdate(doc)
  const sv = Y.encodeStateVector(doc)
  new Drawing(doc).add([newElement('input', { x: 10, y: 10 }, { item: IO.id }), { ...newElement('button', { x: 10, y: 60 }), text: '등록' } as Draft])
  return [first, Y.encodeStateAsUpdate(doc, sv)]
}

function frames(updates: Uint8Array[]): Uint8Array {
  const e = encoding.createEncoder()
  encoding.writeVarUint(e, updates.length)
  for (const u of updates) encoding.writeVarUint8Array(e, u)
  return encoding.toUint8Array(e)
}

beforeEach(() => {
  vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
    const url = new URL(path, 'http://x')
    if (url.pathname === '/api/projects') return [{ id: 1, code: 'P', name: '프로젝트' }]
    if (url.pathname === '/api/projects/1/biz') return [{ id: 3, code: 'BD', name: '증거금', active: true }]
    if (url.pathname === '/api/meta') return TEST_META
    if (url.pathname === '/api/items/5/baseline-diff') {
      return {
        baseline: BASELINE, state: 'SAME', before: SCREEN, after: SCREEN, changed: [], template: null, names: NAMES, refs: [], document: null,
        childTemplate: null, children: [], links: [],
      } satisfies BaselineDiff
    }
    if (url.pathname === '/api/projects/1/baselines/7/documents/5') return new Blob([frames(kept()) as BlobPart])
    if (url.pathname === '/api/projects/1/baselines/7/items' && url.searchParams.get('parent') === '5') {
      return { baseline: BASELINE, items: [IO], links: [], ends: [], outside: [], refs: [], names: NAMES } satisfies BaselineList
    }
    if (url.pathname === '/api/projects/1/baselines/7/templates/SCREEN_IO') return structuredClone(TEMPLATE)
    throw new Error(`unexpected GET ${path}`)
  })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  resetLookups()
  resetMetaCache()
})

describe('BaselineDocumentPage', () => {
  it('reads the updates a baseline keeps into one document', () => {
    const doc = keptDocument(frames(kept()))
    expect(doc.getXmlFragment('default').length).toBe(2)
    expect(new Drawing(doc).elements().map((e) => e.kind)).toEqual(['input', 'button'])
  })

  it('opens the 화면\'s document as kept, read only, its drawing with the IO 항목 as they were', async () => {
    render(
      <MemoryRouter initialEntries={['/baselines/7/items/5']}>
        <BizProvider>
          <Routes>
            <Route path="/baselines/:bid/items/:id" element={<BaselineDocumentPage />} />
          </Routes>
        </BizProvider>
      </MemoryRouter>,
    )
    const page = await screen.findByRole('region', { name: 'SCR-0005 문서 (기준선)' })
    expect(within(page).getByText('기준선 · 현행 기준선 · 현행 확정')).toBeTruthy()
    const editor = await within(page).findByRole('textbox', { name: '문서 (기준선)' })
    await waitFor(() => expect(editor.textContent).toContain('주문을 등록한다.'))
    expect(editor.getAttribute('contenteditable')).toBe('false')
    const drawing = await waitFor(() => {
      const d = page.querySelector<HTMLElement>('.drawpreview')
      if (!d) throw new Error('no drawing yet')
      return d
    })
    await waitFor(() => expect(within(drawing).getByText('주문번호')).toBeTruthy())
    expect(within(drawing).getByText('등록')).toBeTruthy()
    expect(within(drawing).queryByRole('link', { name: '그림 탭에서 열기' })).toBeNull()
    expect(within(page).getByRole('link', { name: '지금과 비교' }).getAttribute('href')).toBe('/items/5?tab=baseline')
  })
})
