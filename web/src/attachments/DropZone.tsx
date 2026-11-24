import { useRef } from 'react'

/**
 * The 첨부 tab's large, visible target: 파일 선택 (several at once), and the place a drag shows it is taken (`over`).
 * Drops and pastes are the tab's own, anywhere in it, so a near miss still attaches.
 */
export function DropZone({ over, onFiles }: { over: boolean; onFiles: (files: File[]) => void }) {
  const input = useRef<HTMLInputElement>(null)
  return (
    <div className={`dropzone${over ? ' over' : ''}`}>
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
