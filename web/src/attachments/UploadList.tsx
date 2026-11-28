import { ErrorNote } from '../ui/State'
import { fileSize } from './api'
import type { Upload } from './useUploads'

/**
 * Files on their way up: each with its name and size, then 올리는 중…, or why it failed with 다시 시도 (when that can help)
 * and 빼기; a staged one (a comment not yet sent) with 빼기 alone.
 */
export function UploadList({ uploads, label, onRetry, onRemove }: {
  uploads: Upload[]
  label: string
  onRetry: (key: number) => void
  onRemove: (key: number) => void
}) {
  if (!uploads.length) return null
  return (
    <ul className="uplist" aria-label={label}>
      {uploads.map((u) => (
        <li key={u.key} className={`upchip ${u.state}`}>
          <span className="upname">{u.file.name}</span>
          <span className="meta">{fileSize(u.file.size)}</span>
          {u.state === 'uploading' && <span className="meta">올리는 중…</span>}
          {u.state === 'failed' && <ErrorNote inline>{u.error}</ErrorNote>}
          {u.state === 'failed' && u.retry && <button type="button" className="btn ghost sm" onClick={() => onRetry(u.key)}>다시 시도</button>}
          {u.state !== 'uploading' && <button type="button" className="btn ghost sm" onClick={() => onRemove(u.key)}>빼기</button>}
        </li>
      ))}
    </ul>
  )
}
