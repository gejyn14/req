import { useRef } from 'react'

/**
 * The 첨부 tab's large, visible target: 파일 선택 (several at once), and the place a drag shows it is taken (`over`).
 * Drops and pastes are the tab's own, anywhere in it, so a near miss still attaches.
 */
export function DropZone({ over, onFiles, label = '파일 선택', accept, one = false, disabled = false }: {
  over: boolean
  onFiles: (files: File[]) => void
  /** The file input's name (엑셀 가져오기: 엑셀 파일). */
  label?: string
  accept?: string
  /** One file at a time (엑셀 가져오기). */
  one?: boolean
  disabled?: boolean
}) {
  const input = useRef<HTMLInputElement>(null)
  return (
    <div className={`dropzone${over ? ' over' : ''}`}>
      <span>파일을 끌어다 놓거나 붙여넣기 · </span>
      <button type="button" className="linkbtn" disabled={disabled} onClick={() => input.current?.click()}>파일 선택</button>
      <FilePicker inputRef={input} label={label} accept={accept} one={one} onFiles={onFiles} />
    </div>
  )
}

/** A hidden multi-file input (`one`: a single file); its button is the caller's. */
export function FilePicker({ inputRef, label, accept, one = false, onFiles }: {
  inputRef: React.RefObject<HTMLInputElement | null>; label: string; accept?: string; one?: boolean; onFiles: (files: File[]) => void
}) {
  return (
    <input ref={inputRef} type="file" multiple={!one} accept={accept} hidden aria-label={label} onChange={(e) => {
      const files = Array.from(e.currentTarget.files ?? [])
      e.currentTarget.value = '' // the same file can be picked again
      if (files.length) onFiles(files)
    }} />
  )
}
