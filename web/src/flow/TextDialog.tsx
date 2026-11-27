import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

export interface TextDialogProps {
  title: string
  /** What the text is (반려 사유, 보완할 내용); without it the dialog only asks before the action. */
  label?: string
  /** The text may be left empty. */
  optional?: boolean
  /** Where the text goes, under the title. */
  note?: string
  /** Shown between the note and the text. */
  children?: ReactNode
  submitLabel: string
  /** Resolves to null when done (the dialog then closes itself through onClose), else why not. */
  onSubmit: (text: string) => Promise<string | null>
  onClose: () => void
}

/** An action asked once, with a text when it takes one (반려, 보완요청, 확인요청); Ctrl+Enter sends it, Esc closes. */
export function TextDialog({ title, label, optional, note, children, submitLabel, onSubmit, onClose }: TextDialogProps) {
  const [text, setText] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const box = useRef<HTMLTextAreaElement>(null)
  const send = useRef<HTMLButtonElement>(null)
  const titleId = useId()
  useEffect(() => (box.current ?? send.current)?.focus(), [])

  const submit = async (e?: FormEvent) => {
    e?.preventDefault()
    if (label && !optional && text.trim() === '') {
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
        {children}
        {label && (
          <label className="field"><span>{label}</span>
            <textarea ref={box} className="inp" aria-label={label} rows={optional ? 3 : 5} maxLength={9000} value={text}
              onChange={(e) => setText(e.target.value)} />
          </label>
        )}
        {error && <p className="error" role="alert">{error}</p>}
        <div className="mactions">
          <div className="grow" />
          <button type="button" className="btn" onClick={onClose}>취소</button>
          <button ref={send} type="submit" className="btn primary" disabled={busy}>{submitLabel}</button>
        </div>
      </form>
    </div>,
    document.body,
  )
}
