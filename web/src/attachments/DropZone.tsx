import { useRef, useState } from 'react'
import { dragsFiles, filesOf } from './files'

/**
 * The 첨부 tab's large target: files dropped on it, or picked with 파일 선택 (several at once). Pasting is the tab's
 * own (anywhere in it), so the zone only says so.
 */
export function DropZone({ onFiles }: { onFiles: (files: File[]) => void }) {
  const input = useRef<HTMLInputElement>(null)
  const [over, setOver] = useState(false)
  return (
    <div className={`dropzone${over ? ' over' : ''}`}
      onDragOver={(e) => {
        if (!dragsFiles(e.dataTransfer)) return
        e.preventDefault()
        setOver(true)
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault()
        setOver(false)
        const files = filesOf(e.dataTransfer, false)
        if (files.length) onFiles(files)
      }}>
      <span>파일을 끌어다 놓거나 붙여넣기 · </span>
      <button type="button" className="linkbtn" onClick={() => input.current?.click()}>파일 선택</button>
      <FilePicker inputRef={input} label="파일 선택" onFiles={onFiles} />
    </div>
  )
}

/** A hidden multi-file input; its button is the caller's. */
export function FilePicker({ inputRef, label, onFiles }: {
  inputRef: React.RefObject<HTMLInputElement | null>; label: string; onFiles: (files: File[]) => void
}) {
  return (
    <input ref={inputRef} type="file" multiple hidden aria-label={label} onChange={(e) => {
      const files = Array.from(e.currentTarget.files ?? [])
      e.currentTarget.value = '' // the same file can be picked again
      if (files.length) onFiles(files)
    }} />
  )
}
