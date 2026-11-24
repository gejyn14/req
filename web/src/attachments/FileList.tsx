import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { keymap, matches } from '../keymap'
import { platform } from '../platform'
import { seoulText } from '../time'
import { fileSize, fileUrl } from './api'
import { isImage, openFile } from './files'
import type { AttachmentView } from './types'

/** A picture's thumbnail: the file itself, loaded when it scrolls into view, in a fixed box (no server thumbnails). */
export function Thumb({ a, onOpen }: { a: AttachmentView; onOpen: () => void }) {
  return (
    <button type="button" className="attthumb" tabIndex={-1} aria-hidden="true" onClick={onOpen}>
      <img loading="lazy" src={fileUrl(a.id)} alt="" />
    </button>
  )
}

/**
 * The files of an item (the 첨부 tab), newest first: a thumbnail for pictures, the name (opens it: a picture full size
 * here, a PDF in a window, anything else as a download), size, who uploaded it and when; then the row's `action`.
 */
export function FileList({ files, label, users, action }: {
  files: AttachmentView[]
  label: string
  users: ReadonlyMap<number, string>
  action?: (a: AttachmentView) => React.ReactNode
}) {
  const [shown, setShown] = useState<AttachmentView | null>(null)
  return (
    <>
      <ul className="attlist" aria-label={label}>
        {files.map((a) => (
          <li key={a.id} className="attrow">
            {isImage(a) ? <Thumb a={a} onOpen={() => setShown(a)} /> : <span className="atticon" aria-hidden="true">{extOf(a.fileName)}</span>}
            <div className="attmain">
              <button type="button" className="linkbtn attname" aria-label={`${a.fileName} 열기`} onClick={() => openFile(a, setShown)}>
                {a.fileName}
              </button>
              <span className="meta">
                {fileSize(a.size)} · {users.get(a.uploadedBy) ?? `#${a.uploadedBy}`} · {seoulText(a.uploadedAt)}
              </span>
            </div>
            {action?.(a)}
          </li>
        ))}
      </ul>
      {shown && <ImageView a={shown} onClose={() => setShown(null)} />}
    </>
  )
}

/** A comment's files under its text: pictures as small thumbnails, the rest by name; `onRemove` for the author's own. */
export function CommentFiles({ files, onRemove }: { files: AttachmentView[]; onRemove?: (a: AttachmentView) => void }) {
  const [shown, setShown] = useState<AttachmentView | null>(null)
  if (!files.length) return null
  return (
    <>
      <ul className="cfiles" aria-label="댓글 첨부 파일">
        {files.map((a) => (
          <li key={a.id} className="cfile">
            {isImage(a) && <Thumb a={a} onOpen={() => setShown(a)} />}
            <button type="button" className="linkbtn" aria-label={`${a.fileName} 열기`} onClick={() => openFile(a, setShown)}>{a.fileName}</button>
            {onRemove && <button type="button" className="btn ghost sm" aria-label={`${a.fileName} 삭제`} onClick={() => onRemove(a)}>×</button>}
          </li>
        ))}
      </ul>
      {shown && <ImageView a={shown} onClose={() => setShown(null)} />}
    </>
  )
}

/** A picture full size over the page; keymap.closeViewer or 닫기 closes it, 다운로드 saves it. */
export function ImageView({ a, onClose }: { a: AttachmentView; onClose: () => void }) {
  const close = useRef<HTMLButtonElement>(null)
  useEffect(() => close.current?.focus(), [])
  return createPortal(
    <div className="imgview" role="dialog" aria-modal="true" aria-label={a.fileName} onClick={onClose}
      onKeyDown={(e) => {
        if (!matches(e.nativeEvent, keymap.closeViewer)) return
        e.preventDefault() // before the drawer's own Esc
        e.stopPropagation()
        onClose()
      }}>
      <div className="imgbar" onClick={(e) => e.stopPropagation()}>
        <span className="imgname">{a.fileName}</span>
        <button type="button" className="btn sm" onClick={() => platform.download(fileUrl(a.id), a.fileName)}>다운로드</button>
        <button ref={close} type="button" className="btn sm" onClick={onClose}>닫기</button>
      </div>
      <img src={fileUrl(a.id)} alt={a.fileName} onClick={(e) => e.stopPropagation()} />
    </div>,
    document.body,
  )
}

/** A file's extension for its icon (HWP, XLSX…), or 파일. */
function extOf(name: string): string {
  const dot = name.lastIndexOf('.')
  const ext = dot > 0 ? name.slice(dot + 1) : ''
  return ext && ext.length <= 5 ? ext.toUpperCase() : '파일'
}
