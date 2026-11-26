import { Editor } from '@tiptap/core'
import { fireEvent } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { richExtensions } from './extensions'
import { projectText, type RichNode } from './value'
import fixtureText from '../../../server/src/test/resources/richtext/projection.json?raw'

interface EditorCase {
  name: string
  html: string
  doc: RichNode
  text: string
}

/** The fixture's cases made by the editor: their documents the server's RichTextTest also checks against its allowlist. */
const editorCases = (JSON.parse(fixtureText) as { cases: (EditorCase | { html?: undefined })[] }).cases.filter((c): c is EditorCase => !!c.html)

let editor: Editor | null = null
const make = (html: string) => {
  editor = new Editor({ extensions: richExtensions(), content: html })
  return editor.getJSON() as RichNode
}

describe('what the editor makes', () => {
  afterEach(() => {
    editor?.destroy()
    editor = null
  })

  it('the fixture holds the editor\'s cases', () => {
    expect(editorCases.length).toBeGreaterThan(0)
  })

  it.each(editorCases.map((c) => [c.name, c] as const))('%s', (_, c) => {
    const doc = make(c.html)
    expect(doc).toEqual(c.doc)
    expect(projectText(doc)).toBe(c.text)
  })
})

describe('keys', () => {
  // jsdom draws nothing: a key that moves the caret scrolls it into view through these.
  beforeAll(() => {
    const rect = { x: 0, y: 0, top: 0, left: 0, bottom: 0, right: 0, width: 0, height: 0, toJSON: () => ({}) }
    Range.prototype.getClientRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] }) as unknown as DOMRectList
    Range.prototype.getBoundingClientRect = () => rect as DOMRect
  })
  afterEach(() => {
    editor?.destroy()
    editor = null
    document.body.replaceChildren()
  })

  // A browser runs input before the `selectionchange` a click or an arrow key made, when the page is busy: the key comes
  // before the editor has heard where the caret went.
  it('a key acts where the page shows the caret, even before the editor heard it move', () => {
    const element = document.body.appendChild(document.createElement('div'))
    editor = new Editor({ element, extensions: richExtensions(), content: '<p>화면 개요입니다.</p><p>주문일자는 영업일 기준으로 정합니다.</p>' })
    const { view } = editor
    view.focus()
    expect(editor.state.selection.from).toBe(1)
    document.getSelection()!.collapse(view.dom.querySelectorAll('p')[1].firstChild!, 0)

    fireEvent.keyDown(view.dom, { key: 'Backspace', keyCode: 8 })
    expect(editor.getJSON().content).toEqual([
      { type: 'paragraph', content: [{ type: 'text', text: '화면 개요입니다.주문일자는 영업일 기준으로 정합니다.' }] },
    ])
  })

  it('an input method key leaves the caret where the editor has it', () => {
    const element = document.body.appendChild(document.createElement('div'))
    editor = new Editor({ element, extensions: richExtensions(), content: '<p>화면 개요입니다.</p><p>주문일자는 영업일 기준으로 정합니다.</p>' })
    const { view } = editor
    view.focus()
    document.getSelection()!.collapse(view.dom.querySelectorAll('p')[1].firstChild!, 0)

    fireEvent.keyDown(view.dom, { key: 'Process', keyCode: 229 })
    expect(editor.state.selection.from).toBe(1)
  })
})
