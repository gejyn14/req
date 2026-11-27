import { ApiError } from '../api/http'
import { attachmentApi } from '../attachments/api'
import { filesOf } from '../attachments/files'

/**
 * The image a paste on the grid carries with no text: a screenshot. With text the paste is of cells (Task 9) and text
 * wins, so this is null then, as for a paste of files that are not images.
 */
export function pastedImage(data: DataTransfer | null): File | null {
  return filesOf(data).find((f) => f.type.startsWith('image/')) ?? null
}

const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/bmp': 'bmp' }
const two = (n: number) => String(n).padStart(2, '0')

/** `스크린샷 yyyy-MM-dd HHmmss.png` in the viewer's local time (the extension follows the image's type). */
export function screenshotName(now: Date, type = 'image/png'): string {
  const day = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`
  return `스크린샷 ${day} ${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}.${EXT[type] ?? 'png'}`
}

/**
 * Uploads a pasted screenshot to the item of the active row (`rowId`; a created row once its create is answered), under
 * {@link screenshotName}; what happened goes to `notify` (a refusal with the server's reason, e.g. the size limit).
 */
export function attachPastedImage(rowId: number | undefined, image: File, store: { realIdOf(id: number): number | null },
  notify?: (text: string) => void): void {
  const itemId = rowId === undefined ? null : rowId >= 0 ? rowId : store.realIdOf(rowId)
  if (itemId === null) {
    if (rowId !== undefined) notify?.('저장된 행에만 첨부할 수 있습니다.')
    return
  }
  const file = new File([image], screenshotName(new Date(), image.type), { type: image.type || 'image/png' })
  attachmentApi.toItem(itemId, file).then(
    () => notify?.(`${file.name} 파일을 첨부했습니다.`),
    (e: unknown) => notify?.(e instanceof ApiError ? e.message : '스크린샷을 첨부하지 못했습니다. 잠시 뒤 다시 해 보세요.'),
  )
}
