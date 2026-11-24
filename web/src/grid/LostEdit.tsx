import { platform } from '../platform'

/**
 * The row being edited was deleted by someone else: the edit went nowhere, and what was typed is kept here to copy.
 * Until it is closed (or the user clicks a cell or presses Esc), typing starts no edit, so keystrokes meant for the
 * deleted row never land in the row now in its place.
 */
export function LostEdit({ text, onClose }: { text: string; onClose: () => void }) {
  return (
    <div className="lostedit" role="status" aria-label="삭제된 행">
      <strong>편집하던 행이 삭제되었습니다</strong>
      {text && <q className="losttext">{text}</q>}
      <span className="meta">닫거나 Esc를 누르면 다시 입력할 수 있습니다.</span>
      <div className="grow" />
      {text && (
        <button type="button" className="btn sm" onMouseDown={(e) => e.preventDefault()}
          onClick={() => platform.writeClipboardText(text).catch(() => {})}>복사</button>
      )}
      <button type="button" className="btn ghost sm" onMouseDown={(e) => e.preventDefault()} onClick={onClose}>닫기</button>
    </div>
  )
}
