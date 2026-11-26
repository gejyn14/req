import type { Editor } from '@tiptap/core'
import type { EditorView } from '@tiptap/pm/view'
import { loadUsers } from '../lookups'

const FENCE = /^ {0,3}(`{3,}|~{3,})/
const HEADING = /^ {0,3}#{1,6} +\S/
const LIST = /^ {0,3}([-*+]|\d{1,9}[.)]) +\S/
const DELIMITER_ROW = /^ *\|? *:?-+:? *(\| *:?-+:? *)*\|? *$/

/**
 * Text that is clearly markdown: a fenced block (an opening and a closing fence), a table (a row with `|` over a
 * delimiter row), or at least two heading or list lines. One `# 공지` or `- 오늘` line is how people type, not markdown.
 */
export function looksLikeMarkdown(text: string): boolean {
  const lines = text.split(/\r?\n/)
  let fences = 0
  let marked = 0
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (FENCE.test(line) && ++fences >= 2) return true
    if (HEADING.test(line) || LIST.test(line)) marked++
    if (i > 0 && line.includes('|') && line.includes('-') && DELIMITER_ROW.test(line) && lines[i - 1].includes('|')) return true
  }
  return marked >= 2
}

/**
 * A paste of plain text that is clearly markdown goes in converted, once the markdown code has loaded: true when it
 * took the paste. Not ProseMirror's own copy (its HTML keeps the marks), and not inside a code block.
 */
export function pasteMarkdown(view: EditorView, event: ClipboardEvent, editor: () => Editor | null): boolean {
  const data = event.clipboardData
  if (!data || data.getData('text/html').includes('data-pm-slice')) return false
  if (view.state.selection.$from.parent.type.spec.code) return false
  const text = data.getData('text/plain')
  if (!text || !looksLikeMarkdown(text)) return false
  void Promise.all([import('./markdown'), loadUsers().catch(() => [])]).then(([md, users]) => {
    const ed = editor()
    if (!ed || ed.isDestroyed) return
    const doc = md.fromMarkdown(text, { itemOf: (href) => md.itemIdOfHref(href, location.origin), users, picture: () => null })
    ed.chain().focus().insertContent(doc.content ?? []).run()
  }, () => {
    // the code did not load (a tab left open across a new version): the text goes in as a plain paste would put it
    const ed = editor()
    if (ed && !ed.isDestroyed) ed.view.pasteText(text)
  })
  return true
}
