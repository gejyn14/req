import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import type { ItemRef } from '../api/types'
import { isImeKey } from '../keymap'
import { HitLabel } from '../search/hits'
import { useSearch } from '../search/useSearch'
import { MAX_REASON } from './gapList'

/** Resolves to null when done, else why not. */
type Run = () => Promise<string | null>

/**
 * A native modal for one bulk action: the browser keeps focus inside, closes it on Esc and returns focus to the button.
 * `ready` false: the submit says `notReady` instead of running.
 */
function ActionDialog({ title, note, submitLabel, ready, notReady, run, onClose, children }: {
  title: string
  note: string
  submitLabel: string
  ready: boolean
  notReady: string
  run: Run
  onClose: () => void
  children?: ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // React's autoFocus runs before the dialog opens, when nothing inside it can take focus yet.
  useEffect(() => {
    ref.current?.showModal()
    ref.current?.querySelector<HTMLElement>('input, button[type="submit"]')?.focus()
  }, [])
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!ready) {
      setError(notReady)
      return
    }
    setBusy(true)
    setError(null)
    const why = await run()
    setBusy(false)
    if (why === null) ref.current?.close()
    else setError(why)
  }
  return (
    <dialog ref={ref} className="gapdialog" aria-labelledby={titleId} onClose={onClose}>
      <form onSubmit={(e) => void submit(e)} onInput={() => setError(null)}>
        <h1 id={titleId}>{title}</h1>
        <p className="meta">{note}</p>
        {children}
        {error && <p className="error" role="alert">{error}</p>}
        <div className="mactions">
          <div className="grow" />
          <button type="button" className="btn" onClick={() => ref.current?.close()}>취소</button>
          <button type="submit" className="btn primary" disabled={busy}>{busy ? '처리하는 중…' : submitLabel}</button>
        </div>
      </form>
    </dialog>
  )
}

const count = (n: number) => `${n.toLocaleString('ko-KR')}건`
const PICK_LIMIT = 20

/** 요구사항에 연결: one BA 요구사항, found by code or name as the link picker finds it. */
export function LinkDialog({ projectId, n, onLink, onClose }: {
  projectId: number
  n: number
  onLink: (ba: ItemRef) => Promise<string | null>
  onClose: () => void
}) {
  const [query, setQuery] = useState('')
  const [ba, setBa] = useState<ItemRef | null>(null)
  const [hi, setHi] = useState(0)
  const { result, pending, error } = useSearch(projectId, query, { types: ['BA_REQ'], limit: PICK_LIMIT, comments: false, enabled: ba === null })
  const matches = ba === null && query.trim() && result ? result.items : []
  const choose = (it: ItemRef | undefined) => {
    if (!it) return
    setBa(it)
    setQuery('')
  }
  return (
    <ActionDialog title="요구사항에 연결" note={`고른 ${count(n)}을 BA 요구사항 하나에 연결합니다. 하위 항목은 부모가 연결되면 함께 빠집니다.`}
      submitLabel={`${count(n)} 연결`} ready={ba !== null} notReady="연결할 BA 요구사항을 고르세요." run={() => onLink(ba!)} onClose={onClose}>
      {ba ? (
        <p className="gapchosen">
          <span className="tcode">{ba.code}</span> {ba.name}
          <button type="button" className="btn ghost sm" onClick={() => setBa(null)}>다시 고르기</button>
        </p>
      ) : (
        <div className="picker">
          <input className="inp" role="combobox" aria-label="BA 요구사항" aria-expanded={matches.length > 0} aria-controls="gap-ba-list"
            aria-autocomplete="list" placeholder="코드나 이름" value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              setHi(0)
            }}
            onKeyDown={(e) => {
              if (isImeKey(e)) return
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault()
                setHi((h) => Math.max(0, Math.min(matches.length - 1, h + (e.key === 'ArrowDown' ? 1 : -1))))
              } else if (e.key === 'Enter' && matches.length > 0) {
                e.preventDefault()
                choose(matches[hi]?.item)
              }
            }} />
          {error && <span className="ierr" role="alert">{error}</span>}
          {query.trim() && (
            <ul id="gap-ba-list" className="gchoices mentionpick" role="listbox" aria-label="찾은 BA 요구사항" onMouseDown={(e) => e.preventDefault()}>
              {matches.length === 0 && <li className="empty">{pending || !result ? '검색 중…' : '일치하는 BA 요구사항이 없습니다'}</li>}
              {matches.map((h, i) => (
                <li key={h.item.id} role="option" aria-selected={i === hi} className={i === hi ? 'hi' : undefined} onMouseEnter={() => setHi(i)}
                  onClick={() => choose(h.item)}>
                  <HitLabel hit={h} q="" />
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </ActionDialog>
  )
}

/** 해당 없음: one line of why, required. */
export function SetAsideDialog({ n, onSetAside, onClose }: { n: number; onSetAside: (reason: string) => Promise<string | null>; onClose: () => void }) {
  const [reason, setReason] = useState('')
  return (
    <ActionDialog title="해당 없음" note={`고른 ${count(n)}은 요구사항이 필요 없는 항목으로 누락에서 뺍니다. 사유와 처리한 사람이 이력에 남습니다.`}
      submitLabel={`${count(n)} 해당 없음`} ready={reason.trim() !== ''} notReady="사유를 적어 주세요." run={() => onSetAside(reason.trim())}
      onClose={onClose}>
      <label className="field"><span>사유</span>
        <input className="inp" aria-label="사유" maxLength={MAX_REASON} placeholder="예: 현행 화면을 그대로 씁니다" value={reason}
          onChange={(e) => setReason(e.target.value)} />
      </label>
    </ActionDialog>
  )
}

/** 누락으로 되돌리기. */
export function UndoDialog({ n, onUndo, onClose }: { n: number; onUndo: Run; onClose: () => void }) {
  return (
    <ActionDialog title="누락으로 되돌리기" note={`고른 ${count(n)}을 다시 누락으로 봅니다. 지금 사유는 이력에 남습니다.`} submitLabel={`${count(n)} 되돌리기`}
      ready notReady="" run={onUndo} onClose={onClose} />
  )
}
