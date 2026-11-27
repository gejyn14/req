import { useEffect, useRef, useState } from 'react'
import { keyLabel, keymap, matches } from '../keymap'
import { platform } from '../platform'

/** The text of an edit whose row someone else deleted; `blocked` until the user acts deliberately. */
export interface Lost {
  text: string
  blocked: boolean
}

/**
 * The keys that, while blocked, do nothing: each would write to the row now in the deleted row's place (start an edit,
 * clear, fill, delete) or, as an undo or redo, to whatever row this user last changed. They were meant for the
 * deleted row's editor.
 */
const BLOCKED_KEYS = [keymap.editCell, keymap.clearCells, keymap.undo, keymap.redo, keymap.fillDown, keymap.deleteRow]

export interface LostEditControl {
  /** The edit ended unsent: keep its text and block writes until the user acts deliberately. */
  keep(text: string): void
  /** A deliberate act (a click on a cell): writes work again, the notice stays. */
  unblock(): void
  /** 닫기 or Esc: the notice goes, writes work again. */
  close(): void
  /** Typing, IME composition and paste start nothing while true. */
  blocked(): boolean
  /** Whether the grid must swallow this key (see BLOCKED_KEYS). */
  swallows(e: KeyboardEvent): boolean
}

/**
 * The state behind LostEdit, for the grid: what was typed into a row someone else deleted, and whether the
 * keystrokes, pastes and undos still on their way are kept from landing anywhere. The control is stable and reads
 * the latest state, so the grid's handlers can use it without re-rendering.
 */
export function useLostEdit(): [Lost | null, LostEditControl] {
  const [lost, setLost] = useState<Lost | null>(null)
  const control = useState<LostEditControl>(() => {
    let current: Lost | null = null
    const set = (l: Lost | null) => {
      current = l
      setLost(l)
    }
    const blocked = () => current?.blocked === true
    return {
      keep: (text) => set({ text, blocked: true }),
      unblock: () => {
        if (current?.blocked) set({ ...current, blocked: false })
      },
      close: () => {
        if (current) set(null)
      },
      blocked,
      swallows: (e) => blocked() && BLOCKED_KEYS.some((k) => matches(e, k)),
    }
  })[0]
  return [lost, control]
}

/**
 * The row being edited was deleted by someone else: the edit went nowhere, and what was typed is kept here to copy.
 * Until it is closed (or the user clicks a cell or presses Esc), typing, pasting, undo and the other writing keys do
 * nothing, so input meant for the deleted row never lands in the row now in its place.
 */
export function LostEdit({ text, onClose }: { text: string; onClose: () => void }) {
  // Where the clipboard cannot be written (plain http, an old browser), the text shows selected, to copy by hand. What
  // 복사 said holds for the text it copied: a later lost edit in the open notice starts fresh.
  const [result, setResult] = useState<{ text: string; copied: boolean } | null>(null)
  const copied = result?.text === text ? (result.copied ? 'yes' : 'no') : null
  const byHand = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    if (copied !== 'no' || !byHand.current) return
    byHand.current.focus()
    byHand.current.select()
  }, [copied])
  const copy = () => platform.writeClipboardText(text).then(() => setResult({ text, copied: true }), () => setResult({ text, copied: false }))
  return (
    <div className="lostedit" role="status" aria-label="삭제된 행">
      <strong>편집하던 행이 삭제되었습니다</strong>
      {text && <q className="losttext">{text}</q>}
      <span className="meta">닫거나 Esc를 누르면 다시 입력할 수 있습니다.</span>
      <div className="grow" />
      {copied === 'yes' && <span className="meta">복사했습니다</span>}
      {text && (
        <button type="button" className="btn sm" onMouseDown={(e) => e.preventDefault()} onClick={() => void copy()}>복사</button>
      )}
      <button type="button" className="btn ghost sm" onMouseDown={(e) => e.preventDefault()} onClick={onClose}>닫기</button>
      {copied === 'no' && (
        <div className="lostcopy">
          <span>복사하지 못했습니다. 아래 글이 선택되어 있으니 {keyLabel(String(keymap.copy))}로 복사하세요.</span>
          <textarea ref={byHand} readOnly aria-label="복사할 글" value={text} rows={Math.min(4, text.split('\n').length)} />
        </div>
      )}
    </div>
  )
}
