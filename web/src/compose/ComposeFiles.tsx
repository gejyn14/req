import { useCallback, useEffect, useImperativeHandle, useState, type Ref } from 'react'
import { attachmentApi, useAttachmentLimit } from '../attachments/api'
import { DropZone } from '../attachments/DropZone'
import { FileList } from '../attachments/FileList'
import { dragsFiles, filesOf } from '../attachments/files'
import type { AttachmentView } from '../attachments/types'
import { UploadList } from '../attachments/UploadList'
import { useUploads } from '../attachments/useUploads'
import { ErrorNote } from '../ui/State'
import { useNames } from '../useLookups'

export interface ComposeFilesHandle {
  add(files: File[]): void
}

/**
 * 첨부 on 요구사항 쓰기: files go up as the requirement's own, as its pictures do, so the first one saves it into being
 * (`ensure`). Lists what it has; the uploader removes their own. `onBusy`: how many are on their way up.
 */
export function ComposeFiles({ projectId, itemId, me, ensure, onBusy, ref }: {
  projectId: number
  itemId: number | null
  me: number
  ensure: () => Promise<number>
  onBusy: (count: number) => void
  ref?: Ref<ComposeFilesHandle>
}) {
  const { users } = useNames(projectId)
  const limit = useAttachmentLimit()
  const { uploads, add, send, remove } = useUploads(limit)
  const [files, setFiles] = useState<AttachmentView[]>([])
  const [over, setOver] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  const reload = useCallback(() => setTick((n) => n + 1), [])

  useEffect(() => {
    if (itemId === null) return
    let live = true
    attachmentApi.forItem(itemId).then((f) => live && setFiles(f), () => {})
    return () => {
      live = false
    }
  }, [itemId, tick])
  const busy = uploads.filter((u) => u.state === 'uploading').length
  useEffect(() => onBusy(busy), [busy, onBusy])

  const to = useCallback(async (file: File) => attachmentApi.toItem(await ensure(), file), [ensure])
  const upload = useCallback((list: File[]) => {
    if (list.length) void add(list, to).then(reload)
  }, [add, to, reload])
  useImperativeHandle(ref, () => ({ add: upload }), [upload])

  return (
    <section className="wfield wfiles" aria-label="첨부"
      onDragOver={(e) => {
        if (!dragsFiles(e.dataTransfer)) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'copy'
        setOver(true)
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false)
      }}
      onDrop={(e) => {
        setOver(false)
        const list = filesOf(e.dataTransfer, false)
        if (!list.length) return
        e.preventDefault()
        upload(list)
      }}>
      <span className="ilabel">첨부</span>
      <DropZone over={over} onFiles={upload} />
      <UploadList uploads={uploads} label="올리는 파일" onRemove={remove} onRetry={(key) => void send(to, [key]).then(reload)} />
      {error && <ErrorNote>{error}</ErrorNote>}
      {files.length > 0 && (
        <FileList files={files} label="첨부 파일 목록" users={users}
          action={(a) => a.uploadedBy === me && (
            <button type="button" className="btn ghost sm" onClick={() => {
              setError(null)
              attachmentApi.remove(a.id).then(reload, () => setError('파일을 지우지 못했습니다.'))
            }}>삭제</button>
          )} />
      )}
    </section>
  )
}
