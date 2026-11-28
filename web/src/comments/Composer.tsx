import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ApiError } from '../api/http'
import { attachmentApi, useAttachmentLimit } from '../attachments/api'
import { FilePicker } from '../attachments/DropZone'
import { dragsFiles, filesOf } from '../attachments/files'
import { UploadList } from '../attachments/UploadList'
import { useUploads } from '../attachments/useUploads'
import { isImeKey, keyLabel, keymap, matches } from '../keymap'
import { useProjectId } from '../biz/BizContext'
import { searchUsers, type UserRef } from '../lookups'
import { searchProject, type ItemHit } from '../search/api'
import { hitCode } from '../search/hits'
import { ErrorNote } from '../ui/State'
import { insertMention, itemToken, mentionQuery, mentionToken, shownOf, toBody, toShown, type MentionQuery, type Shown } from './mentions'

const SEARCH_MS = 200
export const MAX_BODY = 10_000
/** The `#` picker shows this many items. */
const ITEM_LIMIT = 8


export interface ComposerProps {
  /** The textarea's accessible name. */
  label: string
  submitLabel: string
  placeholder?: string
  initial?: string
  autoFocus?: boolean
  /**
   * Resolves once saved (the text is cleared), to the new comment's id where it takes files; a rejection keeps the text
   * and shows why.
   */
  onSubmit: (body: string) => Promise<void | number>
  /**
   * Files can be staged (pasted, dropped, 파일 첨부) as chips; on send the comment is saved first, then each file goes to
   * it. One that fails stays with 다시 시도, the comment saved.
   */
  attachments?: boolean
  /** After the comment and every file staged with it are saved (or the failed ones taken off). */
  onSaved?: () => void
  /** keymap.commentCancel; without it Esc goes on to the drawer. */
  onCancel?: () => void
  searchUsers?: (q: string, itemId?: number) => Promise<UserRef[]>
  /** The item the comment is on: who wrote on it, then its 업무's people, come first for `@`. */
  itemId?: number
  /** Items for `#`; without it, the app's current project by code or name. */
  searchItems?: (q: string) => Promise<ItemHit[]>
}

interface Picker {
  q: MentionQuery
  caret: number
  /** People for `@`, items for `#`. */
  hits: UserRef[] | ItemHit[]
  hi: number
}

const tokenOf = (hit: UserRef | ItemHit) => ('item' in hit
  ? itemToken(hit.item.id, `${hit.item.code} ${hit.item.name ?? ''}`.trim())
  : mentionToken(hit.id, hit.displayName))

/** How a picked mention reads in the box: its name, with the login when another pick already reads the same. */
function shownFor(hit: UserRef | ItemHit, token: string, picks: readonly Shown[]): string {
  const shown = shownOf(token)
  const taken = picks.find((p) => p.shown === shown)
  return taken && taken.token !== token && !('item' in hit) ? `${shown}(${hit.login})` : shown
}

/**
 * A comment textarea. keymap.commentSubmit sends, keymap.commentCancel closes. Typing `@` and a name offers users after a
 * pause, `#` and a code or name items (↑/↓ choose, Enter or Tab inserts it, Esc closes the list); while an IME
 * composition is open (Korean), no key picks or sends. The box shows a mention as `@이름`; the token behind it goes in the
 * body that is sent.
 */
export function Composer({
  label, submitLabel, placeholder, initial = '', autoFocus, onSubmit, onCancel, searchUsers: search = searchUsers, searchItems, attachments = false,
  onSaved, itemId,
}: ComposerProps) {
  const projectId = useProjectId()
  const items = searchItems ?? ((q: string) => (projectId === null ? Promise.resolve([])
    : searchProject(projectId, q, { comments: false, limit: ITEM_LIMIT }).then((r) => r.items)))
  const [start] = useState(() => toShown(initial))
  const [text, setText] = useState(start.text)
  const picks = useRef<Shown[]>(start.picks)
  const files = useUploads(useAttachmentLimit())
  const fileInput = useRef<HTMLInputElement>(null)
  /** The comment saved while some of its files are not: they go to it, and the text cannot be sent again. */
  const [savedId, setSavedId] = useState<number | null>(null)
  const [picker, setPicker] = useState<Picker | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const box = useRef<HTMLTextAreaElement>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const asked = useRef(0)
  const caretAfter = useRef<number | null>(null)

  useEffect(() => {
    if (autoFocus) box.current?.focus()
  }, [autoFocus])
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current)
  }, [])
  useLayoutEffect(() => {
    const c = caretAfter.current
    if (c === null || !box.current) return
    caretAfter.current = null
    box.current.setSelectionRange(c, c)
  }, [text])

  const closePicker = () => {
    asked.current++
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
    setPicker(null)
  }

  const onChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const value = e.currentTarget.value
    const caret = e.currentTarget.selectionStart ?? value.length
    setText(value)
    setError(null)
    const q = mentionQuery(value, caret)
    closePicker()
    if (!q || !q.query) return
    const n = asked.current
    timer.current = setTimeout(() => {
      timer.current = null
      const found: Promise<UserRef[] | ItemHit[]> = q.char === '#' ? items(q.query)
        : itemId === undefined ? search(q.query) : search(q.query, itemId)
      found.then((hits) => {
        if (n !== asked.current) return // typed on meanwhile
        setPicker(hits.length ? { q, caret, hits, hi: 0 } : null)
      }, () => {})
    }, SEARCH_MS)
  }

  const pick = (p: Picker, hit: UserRef | ItemHit) => {
    const token = tokenOf(hit)
    const shown = shownFor(hit, token, picks.current)
    if (!picks.current.some((x) => x.shown === shown)) picks.current = [...picks.current, { shown, token }]
    const next = insertMention(text, p.q, p.caret, shown)
    caretAfter.current = next.caret
    setText(next.text)
    closePicker()
    box.current?.focus()
  }

  const toComment = (id: number) => (f: File) => attachmentApi.toComment(id, f)
  const submit = async () => {
    const body = toBody(text.trim(), picks.current)
    if (!body || busy || savedId !== null) return
    setBusy(true)
    setError(null)
    let id: void | number
    try {
      id = await onSubmit(body)
      setText('')
      picks.current = []
      closePicker()
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '댓글을 저장하지 못했습니다. 잠시 뒤 다시 해 보세요.')
      setBusy(false)
      return
    }
    if (attachments && typeof id === 'number' && files.uploads.length) {
      setSavedId(id) // onSaved once no file is left (the effect below)
      await files.send(toComment(id))
      setBusy(false)
      return
    }
    setBusy(false)
    onSaved?.()
  }
  useEffect(() => {
    if (savedId === null || busy || files.uploads.length) return
    setSavedId(null)
    onSaved?.()
  }, [savedId, busy, files.uploads.length, onSaved])

  const stage = (list: File[]) => {
    if (list.length) files.stage(list)
  }
  const onPaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    if (!attachments || savedId !== null) return
    const list = filesOf(e.clipboardData) // with text on the clipboard: the text, pasted as usual
    if (!list.length) return
    e.preventDefault()
    stage(list)
  }

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (isImeKey(e)) return // the IME owns this key
    const plain = !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey
    if (picker) {
      if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && plain) {
        e.preventDefault()
        const hi = Math.max(0, Math.min(picker.hits.length - 1, picker.hi + (e.key === 'ArrowDown' ? 1 : -1)))
        setPicker({ ...picker, hi })
        return
      }
      if ((e.key === 'Enter' || e.key === 'Tab') && plain) {
        e.preventDefault()
        pick(picker, picker.hits[picker.hi])
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        closePicker()
        return
      }
    }
    if (matches(e.nativeEvent, keymap.commentSubmit)) {
      e.preventDefault()
      void submit()
    } else if (onCancel && matches(e.nativeEvent, keymap.commentCancel)) {
      e.preventDefault()
      onCancel()
    }
  }

  const failedAfterSave = savedId !== null && !busy && files.uploads.some((u) => u.state === 'failed')
  return (
    <div className="composer"
      onDragOver={attachments ? (e) => {
        if (dragsFiles(e.dataTransfer)) e.preventDefault()
      } : undefined}
      onDrop={attachments ? (e) => {
        const list = filesOf(e.dataTransfer, false)
        if (!list.length || savedId !== null) return
        e.preventDefault()
        stage(list)
      } : undefined}>
      <textarea ref={box} className="inp" aria-label={label} placeholder={placeholder} value={text} maxLength={MAX_BODY} rows={3}
        disabled={savedId !== null} aria-expanded={picker !== null} aria-autocomplete="list" onChange={onChange} onKeyDown={onKeyDown}
        onBlur={closePicker} onPaste={onPaste} />
      {picker && (
        <ul className="mentionpick" role="listbox" aria-label={picker.q.char === '#' ? '항목 선택' : '사용자 선택'}>
          {picker.hits.map((h, i) => (
            <li key={'item' in h ? h.item.id : h.id} role="option" aria-selected={i === picker.hi} className={i === picker.hi ? 'hi' : undefined}
              onMouseDown={(e) => {
                e.preventDefault() // keeps the focus in the textarea
                pick(picker, h)
              }}>
              {'item' in h
                ? <><span className="tcode">{hitCode(h)}</span> {h.item.name} {h.item.status && <span className="tstatus">{h.item.status}</span>}</>
                : <><span className="who">{h.displayName}</span> <span className="meta">{h.department} · {h.login}</span></>}
            </li>
          ))}
        </ul>
      )}
      {error && <ErrorNote>{error}</ErrorNote>}
      {attachments && (
        <UploadList uploads={files.uploads} label="첨부할 파일" onRemove={files.remove}
          onRetry={(key) => savedId !== null && void files.send(toComment(savedId), [key])} />
      )}
      {failedAfterSave && <p className="meta">댓글은 등록되었습니다. 올리지 못한 파일은 다시 시도하거나 빼세요.</p>}
      <div className="composerbar">
        <span className="meta">
          @로 사람을 부르고 #으로 요구사항이나 화면을 넣습니다.{attachments ? ' 파일은 붙여 넣어도 됩니다.' : ''} {keyLabel(String(keymap.commentSubmit))}로 등록합니다.
        </span>
        {attachments && savedId === null && (
          <>
            <button type="button" className="btn ghost sm" onClick={() => fileInput.current?.click()}>파일 첨부</button>
            <FilePicker inputRef={fileInput} label="파일 첨부" onFiles={stage} />
          </>
        )}
        {onCancel && <button type="button" className="btn ghost sm" onClick={onCancel}>{savedId !== null ? '닫기' : '취소'}</button>}
        {savedId === null && (
          <button type="button" className="btn primary sm" disabled={busy || !text.trim()} onClick={() => void submit()}>{submitLabel}</button>
        )}
      </div>
    </div>
  )
}
