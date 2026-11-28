import { useState, type ReactNode } from 'react'
import { josa } from '../josa'
import { FormDialog } from '../ui/Dialog'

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

/** An action asked once, with a text when it takes one (반려, 보완요청, 확인요청). */
export function TextDialog({ title, label, optional, note, children, submitLabel, onSubmit, onClose }: TextDialogProps) {
  const [text, setText] = useState('')
  const submit = () => label && !optional && text.trim() === '' ? Promise.resolve(`${label}${josa(label, '을/를')} 적어 주세요.`) : onSubmit(text.trim())
  return (
    <FormDialog title={title} note={note} submitLabel={submitLabel} onSubmit={submit} onClose={onClose}>
      {children}
      {label && (
        <label className="field"><span>{label}</span>
          <textarea className="inp" aria-label={label} rows={optional ? 3 : 5} maxLength={9000} value={text}
            onChange={(e) => setText(e.target.value)} />
        </label>
      )}
    </FormDialog>
  )
}
