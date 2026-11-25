import type { Extensions } from '@tiptap/core'
import Image from '@tiptap/extension-image'
import { TableKit } from '@tiptap/extension-table'
import { Placeholder } from '@tiptap/extensions'
import StarterKit from '@tiptap/starter-kit'
import { fileUrl } from '../attachments/api'
import { allowedHref, attachmentIdOf, attachmentSrc } from './value'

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

/**
 * What a body may hold, the same set req.template.RichText allows: headings 1 to 3, lists, quotes, code, rules, tables,
 * the item's images, and bold, italic, underline, strike, code and links that go where the server lets them.
 */
export function richExtensions(placeholder?: string): Extensions {
  return [
    StarterKit.configure({
      heading: { levels: [1, 2, 3] },
      // it appends a paragraph to a body ending in a list, table or picture on any change, so opening one would rewrite it
      trailingNode: false,
      link: {
        openOnClick: false,
        autolink: true,
        defaultProtocol: 'https',
        isAllowedUri: (url) => allowedHref(url),
        // a pasted address without a scheme gets https; one with another scheme (ftp:, file:) stays text
        shouldAutoLink: (url) => allowedHref(url) || (!/^[a-z][a-z0-9+.-]*:/i.test(url) && allowedHref(`https://${url}`)),
      },
    }),
    AttachmentImage,
    TableKit.configure({ table: { resizable: false } }),
    ...(placeholder ? [Placeholder.configure({ placeholder })] : []),
  ]
}
