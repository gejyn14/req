import { useEffect, useRef, useState } from 'react'
import { keyLabel } from '../keymap'
import type { ItemDto } from '../api/types'
import { Dialog } from '../ui/Dialog'
import { ErrorNote } from '../ui/State'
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
  /** Closing (닫기, Esc, Mod+Enter) with a changed body. */
  onSave: (doc: RichNode) => void
  /** Closing with nothing changed. */
  onClose: () => void
}

/**
 * A rich text cell's editor: a grid cell holds one line of text, so its body is written here. The body is the one the
 * cell held when it opened. There is no 저장 to press: closing it any way keeps what is written, as one edit (one 영향확인
 * for the linked items, not one for each pause in typing). Ctrl+Z on the grid takes the edit back.
 */
export function RichCellDialog({ col, item, typed, upload, onSave, onClose }: RichCellDialogProps) {
  const [initial] = useState(() => docOf(rawValue(col, item)))
  const written = useRef(initial)
  const [uploading, setUploading] = useState(0)
  const [note, setNote] = useState<string | null>(null)
  // The page behind is inert once the dialog opens, so keys typed before the body's editor has loaded land here.
  const catcher = useRef<HTMLTextAreaElement>(null)
  const caught = useRef('')
  const [catching, setCatching] = useState(!!typed)
  // Read by the editor once it has the focus: then the catcher has done its work and goes.
  const read = typed && (() => {
    if (catcher.current) caught.current = catcher.current.value
    setCatching(false)
    return typed() + caught.current
  })
  // Closed while a picture goes up: it saves once the picture is in (the body has its file by then), not before.
  const [closing, setClosing] = useState(false)
  const save = (doc: RichNode | null = written.current) => {
    if (uploading > 0) {
      setNote('그림을 올리는 중입니다. 다 올라가면 저장하고 닫습니다.')
      setClosing(true)
      return
    }
    if (doc === null || sameDoc(doc, initial)) onClose()
    else onSave(doc)
  }
  const later = useRef(save)
  later.current = save
  useEffect(() => {
    if (closing && uploading === 0) later.current()
  }, [closing, uploading])
  return (
    <Dialog title={col.label} size="wide" className="rtdialog" focusSelf={!read} onClose={() => save()}>
      <p className="meta">{item.code}{item.name ? ` · ${item.name}` : ''}</p>
      {catching && (
        <textarea ref={catcher} className="rtcatch" aria-label={`${col.label} 여는 중`} tabIndex={-1} data-autofocus />
      )}
      <RichBody doc={initial} text={textOf(rawValue(col, item))} label={col.label} editable autoFocus typed={read} upload={upload}
        onChange={(d) => {
          written.current = d
        }}
        onSubmit={save} onUploading={setUploading} onError={setNote} />
      {note && <ErrorNote>{note}</ErrorNote>}
      <div className="mactions">
        <span className="meta">닫으면 저장됩니다 · {keyLabel('Mod+Enter')} 또는 Esc로 닫기</span>
        <div className="grow" />
        <button type="button" className="btn primary" disabled={uploading > 0} onClick={() => save()}>닫기</button>
      </div>
    </Dialog>
  )
}
