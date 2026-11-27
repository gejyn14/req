import { act, cleanup, render, waitFor } from '@testing-library/react'
import type { Editor } from '@tiptap/react'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { Drawing, newElement } from '../drawing/model'
import { toMarkdown, type MarkdownOut } from '../richtext/markdown'
import type { RichNode } from '../richtext/value'
import { DocEditor } from './DocEditor'
import { DocProvider } from './DocProvider'
import { MemoryServer, PLAIN_OUT } from './memoryServer'
import { readableCopy } from './readable'

beforeAll(() => {
  const rect = { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON: () => ({}) }
  Range.prototype.getClientRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] }) as unknown as DOMRectList
  Range.prototype.getBoundingClientRect = () => rect as DOMRect
  document.elementFromPoint = () => null
})

const providers: DocProvider[] = []
afterEach(() => {
  cleanup()
  providers.splice(0).forEach((p) => p.destroy())
})

const OUT: MarkdownOut = {
  ...PLAIN_OUT,
  ioTable: (screen) => (screen === null ? { columns: ['항목명', '입출력'], rows: [['주문번호', '입력'], ['합계', '출력']] } : null),
}

const p = (...content: RichNode[]): RichNode => ({ type: 'paragraph', content })
const t = (text: string, marks?: RichNode['marks']): RichNode => (marks ? { type: 'text', text, marks } : { type: 'text', text })
const cell = (type: 'tableHeader' | 'tableCell', text: string): RichNode => ({ type, content: [p(t(text))] })

/** A 화면설계서 with every kind of block a document holds. */
const RICH: RichNode = {
  type: 'doc',
  content: [
    { type: 'heading', attrs: { level: 1 }, content: [t('주문 화면')] },
    { type: 'heading', attrs: { level: 3 }, content: [t('입력 규칙')] },
    p(t('담당 '), { type: 'userMention', attrs: { id: 7, label: '김민준' } }, t(' 확인, 관련 '), { type: 'itemMention', attrs: { id: 11, label: 'SCR-0011 결제' } },
      t(' 화면. '), t('굵게', [{ type: 'bold' }]), t(' 그리고 '), t('기울임', [{ type: 'italic' }]), t(' '), t('코드', [{ type: 'code' }])),
    { type: 'bulletList', content: [
      { type: 'listItem', content: [p(t('하나')), { type: 'orderedList', attrs: { start: 1 }, content: [
        { type: 'listItem', content: [p(t('안의 하나'))] },
        { type: 'listItem', content: [p(t('안의 둘'))] },
      ] }] },
      { type: 'listItem', content: [p(t('둘'))] },
    ] },
    { type: 'orderedList', attrs: { start: 3 }, content: [{ type: 'listItem', content: [p(t('셋째부터'))] }] },
    { type: 'table', content: [
      { type: 'tableRow', content: [cell('tableHeader', '항목'), cell('tableHeader', '설명')] },
      { type: 'tableRow', content: [cell('tableCell', '주문번호'), cell('tableCell', '자동')] },
    ] },
    { type: 'screenIo', attrs: { screen: null } },
    { type: 'screenDrawing' },
    { type: 'image', attrs: { src: 'attachment:42', alt: '첫 화면' } },
    { type: 'blockquote', content: [p(t('인용'))] },
    { type: 'codeBlock', attrs: { language: 'sql' }, content: [t('select 1')] },
    { type: 'horizontalRule' },
    { type: 'paragraph' },
  ],
}

/** The 문서 tab's side: an editor bound to its own Y.Doc. */
function editorOn(doc: Y.Doc, provider?: DocProvider) {
  let editor: Editor | null = null
  render(<DocEditor doc={doc} provider={provider} editable label="문서" onEditor={(e) => {
    editor = e
  }} />)
  return () => {
    if (!editor) throw new Error('no editor yet')
    return editor
  }
}

/** Another client's Y.Doc that only receives updates, as the 그림 tab's does. */
function follower(from: Y.Doc): Y.Doc {
  const doc = new Y.Doc()
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(from))
  from.on('update', (u: Uint8Array) => Y.applyUpdate(doc, u))
  return doc
}

describe('the readable copy from the Y.Doc alone', () => {
  it('equals the editor\'s copy for headings, lists, tables, chips, the IO and drawing blocks and pictures', async () => {
    const a = new Y.Doc()
    const editor = editorOn(a)
    await waitFor(() => editor())
    const b = follower(a)
    act(() => {
      editor().commands.setContent(RICH)
    })
    const json = editor().getJSON() as RichNode
    expect(json.content?.map((n) => n.type)).toEqual(RICH.content!.map((n) => n.type))
    const copy = readableCopy(b, OUT)
    expect(copy.doc).toEqual(json)
    expect(copy.markdown).toBe(toMarkdown(json, OUT).markdown)
    expect(copy.markdown).toContain('| 주문번호 | 입력 |')
  })

  it('equals it after typing and concurrent edits merge, and for a document nobody has written in', async () => {
    const a = new Y.Doc()
    const editor = editorOn(a)
    await waitFor(() => editor())
    const b = follower(a)
    expect(readableCopy(b, OUT).doc).toEqual(editor().getJSON())
    expect(readableCopy(b, OUT).markdown).toBe('')

    act(() => {
      editor().commands.setContent(RICH)
    })
    const other = new Y.Doc()
    Y.applyUpdate(other, Y.encodeStateAsUpdate(a))
    const otherEditor = editorOn(other)
    await waitFor(() => otherEditor())
    act(() => {
      editor().chain().focus('end').insertContent('끝에 쓴 글').run()
      otherEditor().chain().focus('start').insertContent('앞에 쓴 글 ').run()
    })
    act(() => {
      Y.applyUpdate(a, Y.encodeStateAsUpdate(other, Y.encodeStateVector(a)))
    })
    expect(editor().getText()).toContain('앞에 쓴 글')
    expect(editor().getText()).toContain('끝에 쓴 글')
    expect(readableCopy(b, OUT).doc).toEqual(editor().getJSON())
  })

  it('is what a member with no editor sends when the server asks it: the 그림 tab wrote last', async () => {
    const server = new MemoryServer(new Set(['ba1', 'ba2']))
    const docA = new Y.Doc()
    const writer = new DocProvider({ url: 'ws://test/ws/doc/1', doc: docA, connect: server.connector('ba1'), backoffMs: [10], awarenessMs: 0, markdown: () => OUT })
    providers.push(writer)
    const editor = editorOn(docA, writer)
    const docB = new Y.Doc()
    const drawer = new DocProvider({ url: 'ws://test/ws/doc/1', doc: docB, connect: server.connector('ba2'), backoffMs: [10], awarenessMs: 0, markdown: () => OUT })
    providers.push(drawer)
    await waitFor(() => expect(writer.getSnapshot().status).toBe('live'))
    await waitFor(() => expect(drawer.getSnapshot().status).toBe('live'))
    act(() => {
      editor().commands.setContent(RICH)
    })
    await waitFor(() => expect(docB.getXmlFragment('default').length).toBe(RICH.content!.length))
    new Drawing(docB).add([newElement('box', { x: 0, y: 0 })])
    await waitFor(() => expect(server.stored.at(-1)?.user).toBe('ba2'))

    server.askReadable('ba2')
    await waitFor(() => expect(server.readables).toHaveLength(1))
    const sent = server.readables[0]
    expect(sent.user).toBe('ba2')
    expect(sent.seq).toBe(server.head())
    const copy = JSON.parse(sent.json) as { doc: RichNode; markdown: string; drawing: unknown[] }
    expect(copy.doc).toEqual(editor().getJSON())
    expect(copy.markdown).toBe(toMarkdown(editor().getJSON() as RichNode, OUT).markdown)
    expect(copy.drawing).toEqual(new Drawing(docB).elements())
  })

  it('is sent by the writer a pause after typing, not only when the server asks, so a window shut at once keeps the edit (D1 concern 6)', async () => {
    const server = new MemoryServer(new Set(['ba1']))
    const doc = new Y.Doc()
    const writer = new DocProvider({ url: 'ws://test/ws/doc/1', doc, connect: server.connector('ba1'), backoffMs: [10], awarenessMs: 0, readableMs: 30, markdown: () => OUT })
    providers.push(writer)
    const editor = editorOn(doc, writer)
    await waitFor(() => expect(writer.getSnapshot().status).toBe('live'))
    act(() => {
      editor().commands.setContent(RICH)
    })
    await waitFor(() => expect(server.readables).toHaveLength(1))
    expect(server.readables[0].seq, 'it holds the stored edit').toBe(server.head())
    expect((JSON.parse(server.readables[0].json) as { doc: RichNode }).doc).toEqual(editor().getJSON())
    await new Promise((r) => setTimeout(r, 80))
    expect(server.readables, 'once per pause').toHaveLength(1)
  })

  it('carries the drawing, bottom first, so a 기준선 can tell it changed; a document with none carries none', () => {
    const doc = new Y.Doc()
    expect(readableCopy(doc, OUT).drawing).toEqual([])
    const d = new Drawing(doc)
    const [low, high] = d.add([newElement('button', { x: 10, y: 20 }), newElement('input', { x: 40, y: 50 }, { item: 7 })])
    d.restack([high], 'back')
    const copy = readableCopy(doc, OUT)
    expect(copy.drawing.map((e) => e.id)).toEqual([high, low])
    expect(copy.drawing[0]).toMatchObject({ kind: 'input', item: 7, x: 40, y: 50 })
    expect(copy.drawing[1]).toMatchObject({ kind: 'button', x: 10, y: 20, picture: null })
  })
})
