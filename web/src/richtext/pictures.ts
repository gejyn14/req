import type { Editor } from '@tiptap/react'
import { ApiError } from '../api/http'
import { screenshotName } from '../grid/pasteImage'
import { attachmentSrc } from './value'

/** The server serves these as pictures (never SVG, which it serves as a download). */
const PICTURE = /^image\/(png|jpeg|gif|webp|bmp)$/
export const PICTURE_TYPES = 'image/png,image/jpeg,image/gif,image/webp,image/bmp'

export const pictures = (files: File[]) => files.filter((f) => PICTURE.test(f.type))

/**
 * Uploads the pictures in order as the item's files and puts each into the body as `attachment:<id>`, where they were
 * dropped (null: at the cursor), one after another. A pasted one is named like a screenshot.
 */
export async function putPictures(editor: () => Editor | null, files: File[], at: number | null, pasted: boolean,
  upload: (file: File) => Promise<number>, onError?: (text: string) => void, counted?: (delta: number) => void) {
  counted?.(files.length)
  let pos = at
  for (const f of files) {
    const file = pasted ? new File([f], screenshotName(new Date(), f.type), { type: f.type }) : f
    try {
      const id = await upload(file)
      const ed = editor()
      if (!ed || ed.isDestroyed) continue
      const image = { type: 'image', attrs: { src: attachmentSrc(id), alt: file.name } }
      // At the cursor the picture takes a line of its own, and what is typed next goes on the line below it.
      if (pos === null) ed.commands.insertContent([image, { type: 'paragraph' }])
      else ed.commands.insertContentAt(Math.min(pos, ed.state.doc.content.size), image)
      pos = null
    } catch (e) {
      onError?.(e instanceof ApiError ? e.message : `${file.name} 그림을 올리지 못했습니다. 다시 넣어 보세요.`)
    } finally {
      counted?.(-1)
    }
  }
}
