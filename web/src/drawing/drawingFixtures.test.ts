import { Editor } from '@tiptap/core'
import Collaboration from '@tiptap/extension-collaboration'
import StarterKit from '@tiptap/starter-kit'
import { describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { FIELD } from '../doc/DocEditor'
import { Drawing, newElement } from './model'

/**
 * Bytes real Yjs and TipTap made, for the server's req.doc.ScreenDrawingTest: a 문서 tab (client 1) writes the text and
 * later puts an old version back the way 이 버전으로 되돌리기 does (setContent), while a 그림 tab (client 2) draws and
 * moves a widget. Deterministic (fixed client ids and element ids); `npx vitest run -u src/drawing/drawingFixtures.test.ts`
 * writes the file again.
 */
function fixtures() {
  let seed = 7
  vi.spyOn(Math, 'random').mockImplementation(() => {
    seed = (seed * 48271) % 2147483647
    return seed / 2147483647
  })
  const text = new Y.Doc()
  text.clientID = 1
  const draw = new Y.Doc()
  draw.clientID = 2
  text.on('update', (u: Uint8Array, origin: unknown) => origin !== 'relay' && Y.applyUpdate(draw, u, 'relay'))
  draw.on('update', (u: Uint8Array, origin: unknown) => origin !== 'relay' && Y.applyUpdate(text, u, 'relay'))

  const editor = new Editor({ extensions: [StarterKit.configure({ undoRedo: false }), Collaboration.configure({ document: text, field: FIELD })] })
  const capture = (doc: Y.Doc, act: () => void) => {
    const parts: Uint8Array[] = []
    const take = (u: Uint8Array, origin: unknown) => origin !== 'relay' && parts.push(u)
    doc.on('update', take)
    act()
    doc.off('update', take)
    return Y.mergeUpdates(parts)
  }
  const para = (t: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: t }] }] })

  const first = capture(text, () => editor.commands.setContent(para('첫 판')))
  const version = editor.getJSON()
  const drawing = new Drawing(draw)
  const added = capture(draw, () => drawing.add([newElement('input', { x: 40, y: 40 }, { item: 11 }), newElement('button', { x: 40, y: 100 })]))
  const id = drawing.elements()[0].id
  const moved = capture(draw, () => drawing.setFrames([{ id, x: 120, w: 300 }]))
  const second = capture(text, () => editor.commands.setContent(para('둘째 판')))
  const snapshot = Y.encodeStateAsUpdate(text)
  const stateVector = Y.encodeStateVector(text)
  const restore = capture(text, () => editor.commands.setContent(version))
  editor.destroy()
  vi.restoreAllMocks()
  const b64 = (u: Uint8Array) => btoa(Array.from(u, (c) => String.fromCharCode(c)).join(''))
  return {
    text: b64(first), drawing: b64(added), move: b64(moved), text2: b64(second), snapshot: b64(snapshot), stateVector: b64(stateVector),
    restore: b64(restore), elements: drawing.elements().map(({ kind, x, y, w }) => ({ kind, x, y, w })),
  }
}

describe('drawing fixtures for the server', () => {
  it('match the committed file', async () => {
    const f = fixtures()
    expect(f.elements).toEqual([{ kind: 'input', x: 120, y: 40, w: 300 }, { kind: 'button', x: 40, y: 100, w: 96 }])
    await expect(JSON.stringify(f, null, 1) + '\n').toMatchFileSnapshot('../../../server/src/test/resources/doc/drawing.json')
  })
})
