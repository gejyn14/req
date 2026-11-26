import { Editor } from '@tiptap/core'
import { afterEach, expect, it, vi } from 'vitest'
import { richExtensions } from './extensions'
import { pasteMarkdown } from './pasteMarkdown'

vi.mock('./markdown', () => {
  throw new Error('the chunk is gone') // as after a new version, in a tab opened before it
})
vi.mock('../lookups', () => ({ loadUsers: async () => [] }))

let editor: Editor | null = null
afterEach(() => {
  editor?.destroy()
  vi.unstubAllGlobals()
})

it('markdown pasted when its code cannot load goes in as a plain paste would put it, not lost', async () => {
  vi.stubGlobal('ClipboardEvent', class extends Event {
    clipboardData = null
  }) // jsdom has none
  editor = new Editor({ extensions: richExtensions() })
  const text = '- 저장\n- 취소'
  const event = { clipboardData: { getData: (k: string) => (k === 'text/plain' ? text : '') } } as unknown as ClipboardEvent
  expect(pasteMarkdown(editor.view, event, () => editor)).toBe(true)
  await vi.waitFor(() => expect(editor!.getJSON().content).toEqual([
    { type: 'paragraph', content: [{ type: 'text', text: '- 저장' }] },
    { type: 'paragraph', content: [{ type: 'text', text: '- 취소' }] },
  ]))
})
