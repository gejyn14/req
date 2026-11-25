import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { createPortal } from 'react-dom'

export interface TextDialogProps {
  title: string
  /** What the text is (반려 사유, 보완할 내용). */
  label: string
  /** Where the text goes, under the title. */
  note?: string
  submitLabel: string
  /** Resolves to null when done (the dialog then closes itself through onClose), else why not. */
  onSubmit: (text: string) => Promise<string | null>
  onClose: () => void
}

/** A required text for an action (반려, 보완요청); Ctrl+Enter sends it, Esc closes. */
export function TextDialog({ title, label, note, submitLabel, onSubmit, onClose }: TextDialogProps) {
  const [text, setText] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const box = useRef<HTMLTextAreaElement>(null)
  const titleId = useId()
  useEffect(() => box.current?.focus(), [])

  const submit = async (e?: FormEvent) => {
    e?.preventDefault()
    if (text.trim() === '') {
      setError(`${label}을(를) 적어 주세요.`)
      return
    }
    setBusy(true)
    setError(null)
    const why = await onSubmit(text.trim())
    if (why === null) {
      onClose()
      return
    }
    setError(why)
    setBusy(false)
  }

  return createPortal(
    <div className="backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form className="dialog card" role="dialog" aria-modal="true" aria-labelledby={titleId} onSubmit={(e) => void submit(e)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault()
            onClose()
          } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault()
            void submit()
          }
        }}>
        <h3 id={titleId}>{title}</h3>
        {note && <p className="meta">{note}</p>}
        <label className="field"><span>{label}</span>
          <textarea ref={box} className="inp" aria-label={label} rows={5} maxLength={9000} value={text} onChange={(e) => setText(e.target.value)} />
        </label>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="mactions">
          <div className="grow" />
          <button type="button" className="btn" onClick={onClose}>취소</button>
          <button type="submit" className="btn primary" disabled={busy}>{submitLabel}</button>
        </div>
      </form>
    </div>,
    document.body,
  )
}
