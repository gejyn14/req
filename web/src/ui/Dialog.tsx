import { createContext, useContext, useId, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { isImeKey, keymap, matches } from '../keymap'
import { ErrorNote } from './State'

/** What a dialog's button does: resolves to null when done (the dialog then closes), else why not, shown in the dialog. */
export type Action = () => Promise<string | null>

const CloseContext = createContext<() => void>(() => {})

/** Closes the dialog around the caller the way Esc does: onClose runs once it has closed. */
export function useCloseDialog(): () => void {
  return useContext(CloseContext)
}

const FIELD = 'input:not([type=hidden]):not([disabled]), textarea:not([disabled]), select:not([disabled])'

/** The marked control, else the first field, else the first button, else the dialog itself. */
function firstFocus(d: HTMLDialogElement): HTMLElement {
  return d.querySelector<HTMLElement>('[data-autofocus]') ?? d.querySelector<HTMLElement>(FIELD)
    ?? d.querySelector<HTMLElement>('button:not([disabled])') ?? d
}

const outside = (e: { clientX: number; clientY: number }, d: HTMLElement) => {
  const r = d.getBoundingClientRect()
  return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom
}

export interface DialogProps {
  title: ReactNode
  /** Under the title: what happens. A screen reader reads it with the title. */
  note?: ReactNode
  /** A question before an action (alertdialog): the note is what the reader must know first. */
  alert?: boolean
  /** After it closed, whichever way: Esc, 취소, or an action that was done. */
  onClose: () => void
  children: ReactNode
  /** wide: an editor or a long list; full: a picture. */
  size?: 'wide' | 'full'
  /** A click outside closes it too: only where nothing typed can be lost. */
  lightDismiss?: boolean
  /** Its content takes the focus itself once it is ready (a rich text editor). */
  focusSelf?: boolean
  className?: string
}

/**
 * The one dialog of the app: a native modal, so the page behind is inert and Esc closes it. Focus goes to the marked
 * control (`data-autofocus`) or the first field, and back to what had it before once the dialog is gone.
 */
export function Dialog({ title, note, alert, onClose, children, size, lightDismiss, focusSelf, className }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const noteId = useId()
  const closed = useRef(onClose)
  closed.current = onClose
  const pressedOutside = useRef(false)

  useLayoutEffect(() => {
    const d = ref.current!
    const opener = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null
    if (!d.open) d.showModal()
    if (!focusSelf) firstFocus(d).focus()
    return () => {
      // Unmounting removes the dialog without a close event and leaves the focus on the page's body. The opener is
      // inert until the dialog is gone, so the focus goes back once React has removed it.
      queueMicrotask(() => {
        const lost = document.activeElement === null || document.activeElement === document.body
        if (lost && opener?.isConnected) opener.focus({ preventScroll: true })
      })
    }
  }, [focusSelf])

  const close = () => ref.current?.close()
  return createPortal(
    <CloseContext.Provider value={close}>
      <dialog ref={ref} className={['dlg', size, className].filter(Boolean).join(' ')} role={alert ? 'alertdialog' : undefined}
        aria-labelledby={titleId} aria-describedby={note ? noteId : undefined} tabIndex={-1}
        onClose={() => closed.current()}
        // A list inside that takes Esc (a picker's) prevents it, and the dialog stays; the browser's own close request
        // would not wait for the list to answer.
        onCancel={(e) => e.preventDefault()}
        // A modal holds the keyboard: the screen behind (a list, a drawer) must not take its keys or its pastes.
        onKeyDown={(e) => {
          e.stopPropagation()
          if (!matches(e.nativeEvent, keymap.dialogClose) || e.defaultPrevented || isImeKey(e)) return
          e.preventDefault()
          close()
        }}
        onPaste={(e) => e.stopPropagation()}
        onPointerDown={(e) => {
          pressedOutside.current = !!lightDismiss && e.target === ref.current && outside(e, ref.current)
        }}
        onPointerUp={(e) => {
          if (pressedOutside.current && e.target === ref.current && outside(e, ref.current)) close()
          pressedOutside.current = false
        }}>
        <h2 id={titleId} className="dlgtitle">{title}</h2>
        {note && <p id={noteId} className="meta">{note}</p>}
        {children}
      </dialog>
    </CloseContext.Provider>,
    document.body,
  )
}

export interface FormDialogProps extends Omit<DialogProps, 'children'> {
  children?: ReactNode
  submitLabel: string
  /** The submit's label while it runs. */
  busyLabel?: string
  danger?: boolean
  onSubmit: Action
  /** A second way out, on the left: a delete beside a save. */
  other?: { label: string; run: Action }
  /** Left of the buttons: a key hint, or a button of its own (열 삭제). */
  aside?: ReactNode
}

/** A dialog that asks for something and does it: Enter in a field or Ctrl+Enter anywhere submits, an error stays in it. */
export function FormDialog(p: FormDialogProps) {
  const { children, submitLabel, busyLabel, danger, onSubmit, other, aside, ...dialog } = p
  return (
    <Dialog {...dialog}>
      <DialogForm {...{ submitLabel, busyLabel, danger, onSubmit, other, aside }}>{children}</DialogForm>
    </Dialog>
  )
}

function DialogForm({ children, submitLabel, busyLabel, danger, onSubmit, other, aside }: Omit<FormDialogProps, keyof DialogProps> & { children?: ReactNode }) {
  const close = useCloseDialog()
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const run = async (act: Action) => {
    setBusy(true)
    setError(null)
    const why = await act()
    if (why === null) {
      close()
      return
    }
    setError(why)
    setBusy(false)
  }
  const submit = (e?: FormEvent) => {
    e?.preventDefault()
    // A dialog opened from this one (열 삭제's question) is inside it for React: its submit must not reach this form.
    e?.stopPropagation()
    if (!busy) void run(onSubmit)
  }
  return (
    <form className="dlgbody" onSubmit={submit} onInput={() => setError(null)}
      onKeyDown={(e) => {
        if (!isImeKey(e) && matches(e.nativeEvent, keymap.dialogSubmit)) {
          e.preventDefault()
          submit()
        }
      }}>
      {children}
      {error && <ErrorNote>{error}</ErrorNote>}
      <div className="mactions">
        {other && <button type="button" className="btn ghost danger" disabled={busy} onClick={() => void run(other.run)}>{other.label}</button>}
        {aside}
        <div className="grow" />
        <button type="button" className="btn" data-autofocus={danger ? '' : undefined} onClick={close}>취소</button>
        <button type="submit" className={`btn ${danger ? 'danger' : 'primary'}`} disabled={busy}>{busy && busyLabel ? busyLabel : submitLabel}</button>
      </div>
    </form>
  )
}

/** Asks once before an action: the safe button, 취소, has the focus. */
export function ConfirmDialog({ title, note, submitLabel, onConfirm, onClose, danger = true, children }: {
  title: ReactNode
  note: ReactNode
  submitLabel: string
  onConfirm: Action
  onClose: () => void
  /** false for an action that loses nothing (모두 확인): the action, not 취소, is the default. */
  danger?: boolean
  children?: ReactNode
}) {
  return <FormDialog title={title} note={note} alert submitLabel={submitLabel} danger={danger} onSubmit={onConfirm} onClose={onClose}>{children}</FormDialog>
}
