import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { Editor } from '@tiptap/react'
import { MemoryRouter, useLocation } from 'react-router'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { api } from '../api/http'
import type { ItemDto, ListPayload, ResolvedTemplate } from '../api/types'
import { FakeBoardSocket } from '../canvas/testing'
import { DocEditor } from '../doc/DocEditor'
import { resetLookups } from '../lookups'
import { resetMetaCache } from '../meta'
import { TEST_META } from '../panels/testing'
import { DrawingViewContext } from '../richtext/drawingView'
import { toMarkdown } from '../richtext/markdown'
import type { RichNode } from '../richtext/value'
import { DrawingPreview } from './DrawingPreview'
import { Drawing, newElement, type Draft } from './model'

beforeAll(() => {
  const rect = { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON: () => ({}) }
  Range.prototype.getClientRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] }) as unknown as DOMRectList
  Range.prototype.getBoundingClientRect = () => rect as DOMRect
  document.elementFromPoint = () => null
})

const SCREEN: ItemDto = {
  id: 5, type: 'SCREEN', code: 'SCR-0005', name: '주문 화면', bizId: 3, systemId: null, origin: 'NEW', ownerId: null, status: '작성중',
  parentId: null, sortKey: 'a', fields: {}, version: 1, createdBy: 1, updatedBy: 1, updatedAt: '2026-11-26T00:00:00Z',
}
const io = (id: number, name: string): ItemDto => ({
  ...SCREEN, id, type: 'SCREEN_IO', code: `SIO-${id}`, name, status: null, parentId: SCREEN.id, sortKey: String(id), fields: { io: '입력' },
})
const TEMPLATE: ResolvedTemplate = { type: 'SCREEN_IO', version: 1, statuses: [], fields: [] }
const LIST = { project: 1, type: 'SCREEN_IO', parent: SCREEN.id }

let socket: FakeBoardSocket

beforeEach(() => {
  socket = new FakeBoardSocket()
  vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
    const url = new URL(path, 'http://x')
    if (url.pathname === '/api/projects/1/templates/SCREEN_IO') return structuredClone(TEMPLATE)
    if (url.pathname === '/api/projects/1/items' && url.searchParams.get('parent') === '5') {
      return { templateVersion: 1, items: [io(11, '주문번호')], links: [], ends: [], commentCounts: {}, attachmentCounts: {}, impactCounts: {} } satisfies ListPayload
    }
    if (url.pathname === '/api/users' || url.pathname === '/api/projects/1/systems' || url.pathname === '/api/projects/1/items/refs') return []
    if (url.pathname === '/api/meta') return TEST_META
    throw new Error(`unexpected GET ${path}`)
  })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  resetLookups()
  resetMetaCache()
})

function Where() {
  const l = useLocation()
  return <p data-testid="where">{l.pathname + l.search}</p>
}

function open(doc: Y.Doc) {
  let editor: Editor | null = null
  render(
    <MemoryRouter initialEntries={['/items/5']}>
      <DrawingViewContext.Provider value={(d) => <DrawingPreview doc={d} screen={SCREEN} socket={socket} projectId={1} meta={TEST_META} bizList={[]} />}>
        <DocEditor doc={doc} editable label="문서" projectId={1} onEditor={(e) => {
          editor = e
        }} />
      </DrawingViewContext.Provider>
      <Where />
    </MemoryRouter>,
  )
  return () => {
    if (!editor) throw new Error('no editor yet')
    return editor
  }
}

const block = () => document.querySelector<HTMLElement>('[data-type="screenDrawing"]')

describe('the drawing in a 화면설계서', () => {
  it('goes in from the toolbar and draws the document’s own drawing live, rows as the list has them', async () => {
    const doc = new Y.Doc()
    const editor = open(doc)
    fireEvent.click(await screen.findByRole('button', { name: '화면 그림 넣기' }))
    await waitFor(() => expect(block()).not.toBeNull())
    expect(within(block()!).getByText(/아직 그린 것이 없습니다/)).toBeTruthy()

    act(() => {
      new Drawing(doc).add([newElement('input', { x: 100, y: 50 }, { item: 11 }), { ...newElement('button', { x: 100, y: 100 }), text: '등록' } as Draft])
    })
    await waitFor(() => expect(within(block()!).getByText('주문번호')).toBeTruthy())
    expect(within(block()!).getByText('등록')).toBeTruthy()

    act(() => socket.emit({ t: 'items', by: 8, batchId: 'b', items: [io(11, '주문 번호')], deleted: [], ...LIST }))
    await waitFor(() => expect(within(block()!).getByText('주문 번호')).toBeTruthy())

    const json = editor().getJSON() as RichNode
    expect(json.content?.map((n) => n.type)).toContain('screenDrawing')
    expect(JSON.stringify(json)).not.toContain('주문')
    expect(toMarkdown(json, { itemUrl: () => '', itemText: () => '', userName: () => '', ioTable: () => null }).markdown).toBe('')
  })

  it('a click on the drawing, or on its link, opens the 화면’s 그림 tab', async () => {
    const doc = new Y.Doc()
    open(doc)
    fireEvent.click(await screen.findByRole('button', { name: '화면 그림 넣기' }))
    await waitFor(() => expect(block()).not.toBeNull())
    fireEvent.click(block()!.querySelector('.dwstage')!)
    expect(screen.getByTestId('where').textContent).toBe('/items/5?tab=drawing')
    fireEvent.click(within(block()!).getByRole('link', { name: '그림 탭에서 열기' }))
    expect(screen.getByTestId('where').textContent).toBe('/items/5?tab=drawing')
  })
})
