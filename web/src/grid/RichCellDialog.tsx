import { useRef, useState } from 'react'
import { keyLabel } from '../keymap'
import { createPortal } from 'react-dom'
import type { ItemDto } from '../api/types'
import { RichBody } from '../richtext/RichBody'
import { docOf, sameDoc, textOf, type RichNode } from '../richtext/value'
import { rawValue } from './cells'
import type { ColumnDef } from './columns'

export interface RichCellDialogProps {
  col: ColumnDef
  item: ItemDto
  /** Opened by typing: reads what was typed, which goes at the end of the body once it has the focus. */
  typed?: () => string
  /** Puts a picture among the item's files (absent for a row not saved yet). */
  upload?: (file: File) => Promise<number>
  /** 저장 or Mod+Enter with a changed body. */
  onSave: (doc: RichNode) => void
  /** 취소, Esc, or 저장 with nothing changed. */
  onClose: () => void
}

/**
 * A rich text cell's editor: a grid cell holds one line of text, so its body is written here. The body is the one the
 * cell held when it opened; 저장 sends what is written as one edit, 취소 and Esc leave the cell as it was.
 */
export function RichCellDialog({ col, item, typed, upload, onSave, onClose }: RichCellDialogProps) {
  const [initial] = useState(() => docOf(rawValue(col, item)))
  const written = useRef(initial)
  const [uploading, setUploading] = useState(0)
  const [note, setNote] = useState<string | null>(null)
  const save = (doc: RichNode | null = written.current) => {
    if (uploading > 0) {
      setNote('그림을 올리는 중입니다. 다 올라간 뒤에 저장하세요.')
      return
    }
    if (doc === null || sameDoc(doc, initial)) onClose()
    else onSave(doc)
  }
  return createPortal(
    <div className="backdrop">
      <div className="dialog card rtdialog" role="dialog" aria-modal="true" aria-labelledby="rtcell-title"
        onKeyDown={(e) => {
          if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
            e.preventDefault()
            onClose()
          }
        }}>
        <h3 id="rtcell-title">{col.label}</h3>
        <p className="meta">{item.code}{item.name ? ` · ${item.name}` : ''}</p>
        <RichBody doc={initial} text={textOf(rawValue(col, item))} label={col.label} editable autoFocus typed={typed} upload={upload}
          onChange={(d) => {
            written.current = d
          }}
          onSubmit={save} onUploading={setUploading} onError={setNote} />
        {note && <p className="error" role="alert">{note}</p>}
        <div className="mactions">
          <span className="meta">{keyLabel('Mod+Enter')} 저장 · Esc 취소</span>
          <div className="grow" />
          <button type="button" className="btn" onClick={onClose}>취소</button>
          <button type="button" className="btn primary" disabled={uploading > 0} onClick={() => save()}>저장</button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
