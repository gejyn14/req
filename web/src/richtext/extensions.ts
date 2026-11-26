import { Extension, type Extensions } from '@tiptap/core'
import Image from '@tiptap/extension-image'
import { TableKit } from '@tiptap/extension-table'
import { Placeholder } from '@tiptap/extensions'
import { Plugin, Selection } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'
import StarterKit from '@tiptap/starter-kit'
import { fileUrl } from '../attachments/api'
import { mentionExtensions, type MentionHooks } from './mention'
import { ScreenDrawing } from './screenDrawing'
import { ScreenIo } from './screenIo'
import { allowedHref, allowedSchemeless, attachmentIdOf, attachmentSrc } from './value'

/** The id of the file an <img> shows when it is one of this app's attachments (pasted from another body), else null. */
function attachmentIdOfHtml(src: string | null): number | null {
  if (!src) return null
  const own = attachmentIdOf(src)
  if (own !== null) return own
  try {
    const url = new URL(src, window.location.href)
    const m = /^\/api\/attachments\/([1-9][0-9]{0,17})$/.exec(url.pathname)
    return url.origin === window.location.origin && m && !url.search ? Number(m[1]) : null
  } catch {
    return null
  }
}

/**
 * An image is one of the item's files: stored as `attachment:<id>`, shown from where the server serves it. Pictures
 * from anywhere else (a web page, Word's local files) are left out of a paste rather than refused by the server.
 */
const AttachmentImage = Image.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      src: {
        default: null,
        parseHTML: (el: HTMLElement) => {
          const id = attachmentIdOfHtml(el.getAttribute('src'))
          return id === null ? null : attachmentSrc(id)
        },
        renderHTML: (attrs: { src?: unknown }) => {
          const id = attachmentIdOf(attrs.src)
          return id === null ? {} : { src: fileUrl(id) }
        },
      },
    }
  },
  parseHTML() {
    return [{ tag: 'img[src]', getAttrs: (el: HTMLElement) => (attachmentIdOfHtml(el.getAttribute('src')) === null ? false : null) }]
  },
  addInputRules() {
    return []
  },
})

/** A picture drawn by hand, so one whose file cannot be loaded becomes the text `gone` instead of a broken image. */
function pictureOr(gone: string) {
  return AttachmentImage.extend({
    addNodeView() {
      return ({ node }) => {
        const dom = document.createElement('div')
        dom.className = 'rtpic'
        const showGone = () => {
          const note = document.createElement('span')
          note.className = 'rtgone'
          note.textContent = gone
          dom.replaceChildren(note)
        }
        const id = attachmentIdOf(node.attrs.src)
        if (id === null) {
          showGone()
          return { dom }
        }
        const img = document.createElement('img')
        img.src = fileUrl(id)
        if (node.attrs.alt) img.alt = String(node.attrs.alt)
        img.addEventListener('error', showGone, { once: true })
        dom.append(img)
        return { dom }
      }
    },
  })
}

/** How one editor's body is set up, beyond what every body may hold. */
export interface RichOptions {
  placeholder?: string
  /** What a picture whose file cannot be loaded reads as (without it, a broken image). */
  pictureGone?: string
  /** How the chips draw live and the pickers open (without it, a chip is what the writer saw). */
  mentions?: MentionHooks
  /** A co-edited body, whose undo is Yjs's (each person undoes their own changes), not the editor's. */
  shared?: boolean
  /** A co-edited document (req.doc): it may hold the IO view too, which a rich field may not. */
  document?: boolean
}

/**
 * The selection the editor works on is the one the page shows. The editor learns of a selection the browser made (a
 * click, a double click's word, an arrow key it leaves to the browser) from `selectionchange`, which a busy page may run
 * after the next key, since the browser takes input first. So:
 * - Before any key, the editor reads the page's selection, with ProseMirror's own reader (DOMObserver.flush, which
 *   leaves a selection it set itself, a table's cells or a picture, as it is). Backspace right after a click worked on
 *   the old caret, or did nothing.
 * - A triple click selects its paragraph even when that paragraph is the selection already. ProseMirror's own then sets
 *   nothing, and the page goes on showing the word the second click selected, which the editor takes next.
 */
const PageSelection = Extension.create({
  name: 'pageSelection',
  priority: 10_000,
  addProseMirrorPlugins() {
    return [new Plugin({
      props: {
        handleKeyDown: (view, event) => {
          // An input method's key (229) is ProseMirror's to leave alone too: reading the page mid-syllable breaks 한글.
          if (event.keyCode !== 229 && !event.isComposing) (view as EditorView & { domObserver?: { flush?: () => void } }).domObserver?.flush?.()
          return false
        },
        handleTripleClick: (view, pos) => {
          if (!view.state.selection.empty) view.dispatch(view.state.tr.setSelection(Selection.near(view.state.doc.resolve(pos))))
          return false
        },
      },
    })]
  },
})

/**
 * What a body may hold, the same set req.template.RichText allows: headings 1 to 3, lists, quotes, code, rules, tables,
 * the item's images, `#` item and `@` person chips, and bold, italic, underline, strike, code and links that go where
 * the server lets them; a document, the IO view as well.
 */
export function richExtensions({ placeholder, pictureGone, mentions, shared = false, document = false }: RichOptions = {}): Extensions {
  return [
    StarterKit.configure({
      heading: { levels: [1, 2, 3] },
      ...(shared ? { undoRedo: false as const } : {}),
      // it appends a paragraph to a body ending in a list, table or picture on any change, so opening one would rewrite it
      trailingNode: false,
      link: {
        openOnClick: false,
        autolink: true,
        defaultProtocol: 'https',
        isAllowedUri: (url) => allowedHref(url),
        // a pasted address without a scheme gets https; one with another scheme (ftp:, file:) stays text
        shouldAutoLink: (url) => allowedHref(url) || allowedSchemeless(url),
      },
    }),
    pictureGone ? pictureOr(pictureGone) : AttachmentImage,
    TableKit.configure({ table: { resizable: false } }),
    ...mentionExtensions(mentions),
    ...(document ? [ScreenIo, ScreenDrawing] : []),
    ...(placeholder ?[Placeholder.configure({ placeholder })] : []),
    PageSelection,
  ]
}
