import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react'
import { ApiError } from '../api/http'
import type { ItemDto, SessionUser } from '../api/types'
import { attachmentApi, useAttachmentLimit } from '../attachments/api'
import { DropZone } from '../attachments/DropZone'
import { FileList } from '../attachments/FileList'
import { dragsFiles, filesOf } from '../attachments/files'
import type { AttachmentView } from '../attachments/types'
import { UploadList } from '../attachments/UploadList'
import { useUploads } from '../attachments/useUploads'
import { canRewrite } from '../permissions'
import { ErrorNote, Loading } from '../ui/State'
import { useNames } from '../useLookups'

export interface AttachmentsTabProps {
  item: ItemDto
  projectId: number
  /** ListStore.watchAttachments of the item's store: the files load again on each attachments message for the item. */
  watch: (cb: (itemId: number) => void) => () => void
  /** The signed-in user (null: not known yet): what they may add and remove. */
  me: SessionUser | null
  ref?: Ref<AttachmentsTabHandle>
}

/** For DetailPanel: files pasted elsewhere in the panel (its tab button keeps the focus after a click) come here. */
export interface AttachmentsTabHandle {
  add(files: File[]): void
}

const errorText = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback)

/**
 * 첨부: the item's files, newest first, with a large drop zone, 파일 선택 (several at once), and drop and paste anywhere in
 * the tab (the zone lights up while a file is dragged over any of it);
 * each file on its way up shows 업로드 중… (or why it failed, with 다시 시도). 삭제 takes a file off the list, 삭제된 파일
 * shows those with 복원. Those who may change what the item says (canRewrite) add files, and remove and restore any;
 * the uploader removes and restores their own (AttachmentService). Everyone else only reads and opens them.
 */
export function AttachmentsTab({ item, projectId, watch, me, ref }: AttachmentsTabProps) {
  const { users } = useNames(projectId)
  const limit = useAttachmentLimit()
  const { uploads, add, send, remove } = useUploads(limit)
  const [files, setFiles] = useState<AttachmentView[] | null>(null)
  const [removed, setRemoved] = useState<AttachmentView[] | null>(null)
  const [showRemoved, setShowRemoved] = useState(false)
  const [over, setOver] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  const reload = useCallback(() => setTick((n) => n + 1), [])
  const writer = me !== null && canRewrite(me, item.type, item.bizId, item.createdBy, item.ownerIds ?? [])
  const mayRemove = (a: AttachmentView) => writer || a.uploadedBy === me?.id
  const asked = useRef(0)

  useEffect(() => {
    const n = ++asked.current
    Promise.all([attachmentApi.forItem(item.id), showRemoved ? attachmentApi.forItem(item.id, true) : Promise.resolve(null)]).then(
      ([live, gone]) => {
        if (n !== asked.current) return // a newer load is on its way
        setFiles(live)
        setRemoved(gone)
        setError(null)
      },
      (e) => n === asked.current && setError(errorText(e, '첨부 파일을 불러오지 못했습니다. 새로 고쳐 보세요.')),
    )
  }, [item.id, tick, showRemoved])
  useEffect(() => () => void asked.current++, [])
  useEffect(() => watch((id) => {
    if (id === item.id) reload()
  }), [watch, item.id, reload])

  const to = useCallback((file: File) => attachmentApi.toItem(item.id, file), [item.id])
  const upload = (list: File[]) => {
    if (!writer || !list.length) return
    void add(list, to).then(reload)
  }
  useImperativeHandle(ref, () => ({ add: upload }))
  const run = async (action: () => Promise<unknown>) => {
    setError(null)
    try {
      await action()
    } catch (e) {
      setError(errorText(e, '요청을 처리하지 못했습니다. 잠시 뒤 다시 해 보세요.'))
    }
    reload()
  }

  return (
    <section className="attachtab" aria-label="첨부 파일"
      onPaste={(e) => {
        const list = filesOf(e.clipboardData)
        if (!writer || !list.length) return
        e.preventDefault()
        upload(list)
      }}
      onDragOver={(e) => {
        if (!writer || !dragsFiles(e.dataTransfer)) return // not taken: the app's drop guard refuses it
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
        if (!writer || !list.length) return
        e.preventDefault()
        upload(list)
      }}>
      {writer && <DropZone over={over} onFiles={upload} />}
      <UploadList uploads={uploads} label="올리는 파일" onRemove={remove}
        onRetry={(key) => void send(to, [key]).then(reload)} />
      {error && <ErrorNote>{error}</ErrorNote>}
      {!files ? <Loading>첨부 파일을 불러오는 중…</Loading> : (
        <>
          {files.length === 0 && <p className="meta">첨부 파일이 없습니다.</p>}
          <FileList files={files} label="첨부 파일 목록" users={users}
            action={(a) => mayRemove(a) && <button type="button" className="btn ghost sm" onClick={() => void run(() => attachmentApi.remove(a.id))}>삭제</button>} />
        </>
      )}
      <label className="attremoved">
        <input type="checkbox" checked={showRemoved} onChange={(e) => setShowRemoved(e.currentTarget.checked)} /> 삭제된 파일
      </label>
      {showRemoved && removed && (
        removed.length === 0 ? <p className="meta">삭제된 파일이 없습니다.</p> : (
          <FileList files={removed} label="삭제된 파일 목록" users={users}
            action={(a) => mayRemove(a) && <button type="button" className="btn ghost sm" onClick={() => void run(() => attachmentApi.restore(a.id))}>복원</button>} />
        )
      )}
    </section>
  )
}
