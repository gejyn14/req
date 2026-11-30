import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { ChevronDown, ChevronRight, PanelLeftClose, PanelLeftOpen, Plus } from 'lucide-react'
import { ApiError } from '../api/http'
import { useSignedIn } from '../auth/AuthContext'
import { canAddBiz } from '../permissions'
import { Popup } from '../ui/Popup'
import { useAddBiz, useBiz, useBizList, type BizItem, type BizPick } from './BizContext'
import { childrenMap, pathLabel, pathOf, within } from './tree'
import './biz.css'

const FOLDED_KEY = 'req.bizTree.folded'

function readFolded(): boolean {
  try {
    return localStorage.getItem(FOLDED_KEY) === '1'
  } catch {
    return false
  }
}

function writeFolded(v: boolean) {
  try {
    localStorage.setItem(FOLDED_KEY, v ? '1' : '0')
  } catch {
    // not remembered
  }
}

/** What a choice reads as: 전체, 내 업무, or the 업무's name. */
export function pickName(bizList: readonly BizItem[], pick: BizPick): string {
  if (pick === null) return '전체'
  if (pick === 'mine') return '내 업무'
  return bizList.find((b) => b.id === pick)?.name ?? '전체'
}

const matches = (b: BizItem, q: string) => b.name.toLowerCase().includes(q) || b.code.toLowerCase().includes(q)

/**
 * The 업무 as a tree to choose from: 전체, 내 업무 (for one with several), then each 업무 with those under it, folded and
 * opened by its arrow. Typing narrows it; a name no 업무 has offers "'이름' 업무 추가" under the one chosen (the top for
 * 전체), and + beside an 업무 adds one under it, typed in place. Adding is for those who may add 업무 there (canAddBiz).
 */
export function BizTreeList({ pick, onPick, autoFocus }: { pick: BizPick; onPick: (pick: BizPick) => void; autoFocus?: boolean }) {
  const { bizList, own } = useBiz()
  const user = useSignedIn()
  const addBiz = useAddBiz()
  const [q, setQ] = useState('')
  const [open, setOpen] = useState<Set<number>>(() => new Set())
  const [adding, setAdding] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const under = useMemo(() => childrenMap(bizList), [bizList])
  // The way down to what is chosen and to the user's own 업무 starts open.
  useEffect(() => {
    const ids = [...(typeof pick === 'number' ? [pick] : []), ...own]
    setOpen((o) => {
      const next = new Set(o)
      for (const id of ids) for (const b of pathOf(bizList, id).slice(0, -1)) next.add(b.id)
      return next
    })
  }, [pick, own, bizList])

  const query = q.trim().toLowerCase()
  // While typing: the 업무 that match and those above them, all open.
  const shown = useMemo(() => {
    if (!query) return null
    const ids = new Set<number>()
    for (const b of bizList) if (matches(b, query)) for (const p of pathOf(bizList, b.id)) ids.add(p.id)
    return ids
  }, [bizList, query])
  const parent = typeof pick === 'number' ? pick : null
  const exact = bizList.some((b) => b.name.trim().toLowerCase() === query)
  const addHere = !!addBiz && !!query && !exact && canAddBiz(user, parent)

  const add = async (name: string, under: number | null) => {
    if (!addBiz || !name.trim()) return
    setBusy(true)
    setError(null)
    try {
      const made = await addBiz(name, under)
      setQ('')
      setAdding(null)
      if (under !== null) setOpen((o) => new Set(o).add(under))
      onPick(made.id)
    } catch (e) {
      setAdding(null)
      setError(e instanceof ApiError ? e.message : '업무를 추가하지 못했습니다. 잠시 뒤 다시 해 보세요.')
    } finally {
      setBusy(false)
    }
  }

  const toggle = (id: number) => setOpen((o) => {
    const next = new Set(o)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    return next
  })

  const node = (b: BizItem, depth: number) => {
    const kids = (under.get(b.id) ?? []).filter((c) => !shown || shown.has(c.id))
    const isOpen = !!shown || open.has(b.id)
    const plus = !!addBiz && canAddBiz(user, b.id)
    return (
      <li key={b.id}>
        <div className={pick === b.id ? 'btrow on' : 'btrow'} style={{ paddingLeft: depth * 14 }}>
          {kids.length > 0 || adding === b.id ? (
            <button type="button" className="btcaret" aria-label={`${b.name} ${isOpen ? '접기' : '펼치기'}`} aria-expanded={isOpen}
              onClick={() => toggle(b.id)}>{isOpen ? <ChevronDown /> : <ChevronRight />}</button>
          ) : <span className="btcaret" aria-hidden />}
          <button type="button" className="btname" aria-current={pick === b.id || undefined} title={b.code} onClick={() => onPick(b.id)}>
            {b.name}
          </button>
          {plus && (
            <button type="button" className="btplus" aria-label={`${b.name} 아래에 업무 추가`} title="아래에 업무 추가" onClick={() => {
              setAdding(b.id)
              setOpen((o) => new Set(o).add(b.id))
            }}><Plus /></button>
          )}
        </div>
        {isOpen && (kids.length > 0 || adding === b.id) && (
          <ul>
            {kids.map((c) => node(c, depth + 1))}
            {adding === b.id && (
              <li>
                <NewName depth={depth + 1} busy={busy} onDone={(name) => (name ? void add(name, b.id) : setAdding(null))} />
              </li>
            )}
          </ul>
        )}
      </li>
    )
  }

  const tops = (under.get(null) ?? []).filter((b) => !shown || shown.has(b.id))
  return (
    <div className="btlist">
      <input className="inp sm" type="search" aria-label="업무 찾기" placeholder={addBiz ? '업무 찾기, 추가' : '업무 찾기'} value={q}
        autoFocus={autoFocus} autoComplete="off" spellCheck={false}
        onChange={(e) => {
          setQ(e.target.value)
          setError(null)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing && addHere) {
            e.preventDefault()
            void add(q, parent)
          }
        }} />
      {addHere && (
        <button type="button" className="btadd" disabled={busy} onClick={() => void add(q, parent)}>
          <Plus />'{q.trim()}' 업무 추가{parent !== null ? <span className="meta"> · {pickName(bizList, parent)} 아래</span> : null}
        </button>
      )}
      {error && <p className="ierr" role="alert">{error}</p>}
      <ul className="bttree" aria-label="업무 목록">
        {!query && (
          <li>
            <div className={pick === null ? 'btrow on' : 'btrow'}>
              <span className="btcaret" aria-hidden />
              <button type="button" className="btname" aria-current={pick === null || undefined} onClick={() => onPick(null)}>전체</button>
            </div>
          </li>
        )}
        {!query && own.length > 1 && (
          <li>
            <div className={pick === 'mine' ? 'btrow on' : 'btrow'}>
              <span className="btcaret" aria-hidden />
              <button type="button" className="btname" aria-current={pick === 'mine' || undefined} onClick={() => onPick('mine')}>내 업무</button>
            </div>
          </li>
        )}
        {tops.map((b) => node(b, 0))}
        {query && tops.length === 0 && <li className="meta">맞는 업무가 없습니다.</li>}
      </ul>
    </div>
  )
}

/** The name of a new 업무, typed where it will be: Enter adds it, Esc or leaving it empty does not. */
function NewName({ depth, busy, onDone }: { depth: number; busy: boolean; onDone: (name: string | null) => void }) {
  const [name, setName] = useState('')
  const done = useRef(false)
  const finish = (v: string | null) => {
    if (done.current) return
    done.current = true
    onDone(v && v.trim() ? v.trim() : null)
  }
  return (
    <div className="btrow" style={{ paddingLeft: depth * 14 }}>
      <span className="btcaret" aria-hidden />
      <input className="inp sm btnew" aria-label="새 업무 이름" placeholder="새 업무 이름" autoFocus value={name} disabled={busy}
        onChange={(e) => setName(e.target.value)} onBlur={() => finish(name)}
        onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => {
          if (e.nativeEvent.isComposing) return
          if (e.key === 'Enter') {
            e.preventDefault()
            finish(name)
          } else if (e.key === 'Escape') {
            e.preventDefault()
            finish(null)
          }
        }} />
    </div>
  )
}

/** The list pages' 업무 filter on the left: the list shows the rows of the 업무 chosen and of those under it. Folds away. */
export function BizTreeFilter() {
  const { bizList, pick, setPick } = useBiz()
  const [folded, setFolded] = useState(readFolded)
  const fold = (v: boolean) => {
    setFolded(v)
    writeFolded(v)
  }
  if (folded) {
    return (
      <aside className="biztree folded" aria-label="업무">
        <button type="button" className="btfold" aria-label="업무 펼치기" title="업무 펼치기" onClick={() => fold(false)}>
          <PanelLeftOpen /><span className="btpick">{pickName(bizList, pick)}</span>
        </button>
      </aside>
    )
  }
  return (
    <aside className="biztree" aria-label="업무">
      <div className="bthead">
        <span>업무</span>
        <button type="button" className="btfold" aria-label="업무 접기" title="업무 접기" onClick={() => fold(true)}><PanelLeftClose /></button>
      </div>
      <BizTreeList pick={pick} onPick={setPick} />
    </aside>
  )
}

/** A small picker of one 업무 (with those under it), 내 업무 or 전체, for a page's own filter (홈, 현황). */
export function BizTreePicker({ value, label, onChange }: {
  value: BizPick
  /** What the button reads instead of the choice's name (several 업무 a link named). */
  label?: string
  onChange: (pick: BizPick) => void
}) {
  const { bizList } = useBiz()
  const [open, setOpen] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  return (
    <>
      <button ref={button} type="button" className="btn sm btpicker" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(!open)}>
        업무: {label ?? pickName(bizList, value)}<ChevronDown />
      </button>
      {open && button.current && (
        <Popup label="업무 고르기" role="dialog" anchor={button.current} width={280} trigger={button.current} className="btpop"
          onClose={() => setOpen(false)}>
          <BizTreeList pick={value} autoFocus onPick={(p) => {
            onChange(p)
            setOpen(false)
          }} />
        </Popup>
      )}
    </>
  )
}

/** The 업무 an item is in, with those above it, over its title: "증거금 › 통합증거금 › 증거금 산출". */
export function BizPath({ bizId }: { bizId: number | null | undefined }) {
  const bizList = useBizList()
  const path = typeof bizId === 'number' ? pathLabel(bizList, bizId) : ''
  return path ? <p className="bizpath" aria-label="업무 경로">{path}</p> : null
}

/** The 업무 a choice holds for a page's own query, each to be taken with those under it: [] for 전체. */
export function pickIds(pick: BizPick, own: readonly number[]): number[] {
  return pick === null ? [] : pick === 'mine' ? [...own] : [pick]
}

/** Every 업무 a choice covers, those under it included. */
export function pickCovers(bizList: readonly BizItem[], pick: BizPick, own: readonly number[]): number[] | null {
  return pick === null ? null : within(bizList, pickIds(pick, own))
}
