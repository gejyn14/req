import { Editor } from '@tiptap/core'
import { afterEach, describe, expect, it } from 'vitest'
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
