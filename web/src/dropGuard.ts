/**
 * Keeps a file dropped where nothing takes it from opening in the window (and leaving the app, unsaved edits and all):
 * a file drag that no drop target took (none called preventDefault) gets the no-drop cursor, and its drop is cancelled.
 * Targets (the 첨부 tab, the comment composer) run first, being inside the page. Text drags are left alone.
 * Returns the remover.
 */
export function installDropGuard(target: Window): () => void {
  const guard = (e: DragEvent) => {
    if (e.defaultPrevented || !Array.from(e.dataTransfer?.types ?? []).includes('Files')) return
    e.preventDefault()
    if (e.type === 'dragover' && e.dataTransfer) e.dataTransfer.dropEffect = 'none'
  }
  target.addEventListener('dragover', guard)
  target.addEventListener('drop', guard)
  return () => {
    target.removeEventListener('dragover', guard)
    target.removeEventListener('drop', guard)
  }
}
