import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ApiError } from '../api/http'
import type { ItemDto } from '../api/types'
import { CARDINALITIES, type Cardinality } from './api'

/** What a dialog's submit does: resolves to null when done (the dialog then closes), else why not. */
type Submit = () => Promise<string | null>

export const reason = (e: unknown, fallback: string) => (e instanceof ApiError || e instanceof Error) && e.message ? e.message : fallback

function Dialog({ title, submitLabel, danger, onSubmit, other, onClose, children }: {
  title: string
  submitLabel: string
  danger?: boolean
  onSubmit: Submit
  /** A second way out, on the left: a delete beside a save. */
  other?: { label: string; run: Submit }
  onClose: () => void
  children: ReactNode
}) {
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const titleId = useId()
  const run = async (act: Submit) => {
    setBusy(true)
    setError(null)
    const why = await act()
    if (why === null) {
      onClose()
      return
    }
    setError(why)
    setBusy(false)
  }
  const submit = (e: FormEvent) => {
    e.preventDefault()
    void run(onSubmit)
  }
  return createPortal(
    <div className="backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form className="dialog card erd-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} onSubmit={(e) => void submit(e)}
        onKeyDown={(e) => {
          if (e.key !== 'Escape') return
          e.preventDefault()
          onClose()
        }}>
        <h3 id={titleId}>{title}</h3>
        {children}
        {error && <p className="error" role="alert">{error}</p>}
        <div className="mactions">
          {other && <button type="button" className="btn ghost danger" disabled={busy} onClick={() => void run(other.run)}>{other.label}</button>}
          <div className="grow" />
          <button type="button" className="btn" onClick={onClose}>취소</button>
          <button type="submit" className={`btn ${danger ? 'danger' : 'primary'}`} disabled={busy}>{submitLabel}</button>
        </div>
      </form>
    </div>,
    document.body,
  )
}

export interface Pair {
  from: { id: number; name: string }
  to: { id: number; name: string }
}

/** Asks how the two boxes relate, then makes the 관계 (ERD_REL from → to). */
export function ConnectDialog({ pair, onMake, onClose }: {
  pair: Pair
  onMake: (from: number, to: number, cardinality: Cardinality, label: string) => Promise<string | null>
  onClose: () => void
}) {
  const [swap, setSwap] = useState(false)
  const [card, setCard] = useState<Cardinality>('1:N')
  const [label, setLabel] = useState('')
  const [a, b] = swap ? [pair.to, pair.from] : [pair.from, pair.to]
  return (
    <Dialog title="관계 맺기" submitLabel="만들기" onClose={onClose} onSubmit={() => onMake(a.id, b.id, card, label.trim())}>
      <p className="erd-pair"><b>{a.name}</b> → <b>{b.name}</b>
        <button type="button" className="btn sm ghost" onClick={() => setSwap((s) => !s)}>방향 바꾸기</button>
      </p>
      <RelationFields a={a.name} b={b.name} card={card} onCard={setCard} label={label} onLabel={setLabel} />
    </Dialog>
  )
}

/** A 관계 already made: its 차수 and name changed, or the 관계 deleted. */
export function RelationDialog({ pair, cardinality, label: initial, onSave, onDelete, onClose }: {
  pair: Pair
  cardinality: string
  label: string
  onSave: (cardinality: Cardinality, label: string) => Promise<string | null>
  onDelete: Submit
  onClose: () => void
}) {
  const [card, setCard] = useState<Cardinality>(CARDINALITIES.find((c) => c === cardinality) ?? '1:N')
  const [label, setLabel] = useState(initial)
  return (
    <Dialog title="관계 고치기" submitLabel="저장" onClose={onClose} onSubmit={() => onSave(card, label.trim())} other={{ label: '관계 삭제', run: onDelete }}>
      <p className="erd-pair"><b>{pair.from.name}</b> → <b>{pair.to.name}</b></p>
      <RelationFields a={pair.from.name} b={pair.to.name} card={card} onCard={setCard} label={label} onLabel={setLabel} />
    </Dialog>
  )
}

function RelationFields({ a, b, card, onCard, label, onLabel }: {
  a: string
  b: string
  card: Cardinality
  onCard: (c: Cardinality) => void
  label: string
  onLabel: (label: string) => void
}) {
  const say: Record<Cardinality, string> = {
    '1:1': `${a} 하나에 ${b} 하나`,
    '1:N': `${a} 하나에 ${b} 여럿`,
    'N:M': `${a} 여럿에 ${b} 여럿`,
  }
  return (
    <>
      <fieldset className="erd-cards">
        <legend>차수</legend>
        {CARDINALITIES.map((c) => (
          <label key={c}>
            <input type="radio" name="cardinality" value={c} checked={card === c} onChange={() => onCard(c)} />
            <b>{c}</b> {say[c]}
          </label>
        ))}
      </fieldset>
      <label className="field"><span>관계 이름</span>
        <input className="inp" aria-label="관계 이름" maxLength={100} value={label} placeholder="없어도 됩니다" onChange={(e) => onLabel(e.target.value)} />
      </label>
    </>
  )
}

/** A new box: a new row of the 엔터티 (or 테이블) list. A 테이블 takes its physical name as its code. */
export function AddBoxDialog({ physical, noun, onAdd, onClose }: {
  physical: boolean
  noun: string
  onAdd: (name: string, code: string) => Promise<string | null>
  onClose: () => void
}) {
  const [name, setName] = useState('')
  const [code, setCode] = useState('')
  const first = useRef<HTMLInputElement>(null)
  useEffect(() => first.current?.focus(), [])
  const submit = async () => {
    if (physical ? code.trim() === '' : name.trim() === '') return `${physical ? '테이블명' : `${noun}명`}을 적어 주세요.`
    return onAdd(name.trim() || code.trim(), code.trim())
  }
  return (
    <Dialog title={`${noun} 추가`} submitLabel="추가" onClose={onClose} onSubmit={submit}>
      <p className="meta">{noun} 목록에 행이 하나 생기고 여기에 놓입니다.</p>
      {physical && (
        <label className="field"><span>테이블명</span>
          <input ref={first} className="inp" aria-label="테이블명" maxLength={100} value={code} placeholder="TB_ORDER" onChange={(e) => setCode(e.target.value)} />
        </label>
      )}
      <label className="field"><span>{physical ? '논리명' : `${noun}명`}</span>
        <input ref={physical ? undefined : first} className="inp" aria-label={physical ? '논리명' : `${noun}명`} maxLength={200} value={name}
          onChange={(e) => setName(e.target.value)} />
      </label>
    </Dialog>
  )
}

/** A name for a diagram (새 다이어그램, 이름 바꾸기). */
export function NameDialog({ title, initial, submitLabel, onSave, onClose }: {
  title: string
  initial: string
  submitLabel: string
  onSave: (name: string) => Promise<string | null>
  onClose: () => void
}) {
  const [name, setName] = useState(initial)
  return (
    <Dialog title={title} submitLabel={submitLabel} onClose={onClose}
      onSubmit={() => (name.trim() === '' ? Promise.resolve('이름을 적어 주세요.') : onSave(name.trim()))}>
      <label className="field"><span>다이어그램 이름</span>
        <input className="inp" aria-label="다이어그램 이름" autoFocus maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
      </label>
    </Dialog>
  )
}

export function ConfirmDialog({ title, note, submitLabel, onConfirm, onClose }: {
  title: string
  note: string
  submitLabel: string
  onConfirm: Submit
  onClose: () => void
}) {
  return (
    <Dialog title={title} submitLabel={submitLabel} danger onClose={onClose} onSubmit={onConfirm}>
      <p className="meta">{note}</p>
    </Dialog>
  )
}

/** Puts items of the list on the diagram: those of its 업무 taken off it, or for a named diagram any of the list. */
/** A 프로그램's 테이블: `on` of them are on the diagram already. */
export interface ProgramPick {
  code: string
  ids: number[]
  on: number
}

export function PickItemsDialog({ noun, load, onPick, program, onClose }: {
  noun: string
  load: () => Promise<ItemDto[]>
  onPick: (items: ItemDto[]) => Promise<string | null>
  /** 물리 ERD: a 프로그램 code chooses every 테이블 it uses; why not, when it cannot. */
  program?: (code: string) => Promise<ProgramPick | string>
  onClose: () => void
}) {
  const [items, setItems] = useState<ItemDto[] | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const [q, setQ] = useState('')
  const [chosen, setChosen] = useState<ReadonlySet<number>>(new Set())
  const [code, setCode] = useState('')
  const [said, setSaid] = useState('')
  const byProgram = async () => {
    const c = code.trim()
    if (!c || !program || !items) return
    let r: ProgramPick | string
    try {
      r = await program(c)
    } catch (e) {
      r = reason(e, '프로그램을 찾지 못했습니다.')
    }
    if (typeof r === 'string') return setSaid(r)
    const pickable = new Set(items.map((i) => i.id))
    const here = r.ids.filter((id) => pickable.has(id))
    const other = r.ids.length - here.length - r.on
    setChosen((s) => new Set([...s, ...here]))
    setSaid(r.ids.length === 0 ? `${r.code}의 ${noun}이 없습니다.`
      : `${r.code}의 ${noun} ${r.ids.length}개 중 ${here.length}개를 골랐습니다.`
        + (r.on ? ` ${r.on}개는 이미 다이어그램에 있습니다.` : '') + (other > 0 ? ` ${other}개는 다른 업무의 ${noun}입니다.` : ''))
  }
  useEffect(() => {
    let live = true
    load().then((r) => live && setItems(r), (e: unknown) => live && setFailed(reason(e, '목록을 불러오지 못했습니다. 새로 고쳐 보세요.')))
    return () => {
      live = false
    }
  }, [load])
  const shown = useMemo(() => {
    const w = q.trim().toLowerCase()
    return (items ?? []).filter((i) => !w || i.code.toLowerCase().includes(w) || (i.name ?? '').toLowerCase().includes(w)).slice(0, 300)
  }, [items, q])
  const toggle = (id: number) => setChosen((s) => {
    const next = new Set(s)
    if (!next.delete(id)) next.add(id)
    return next
  })
  return (
    <Dialog title="항목 넣기" submitLabel="넣기" onClose={onClose}
      onSubmit={() => (chosen.size === 0 ? Promise.resolve(`넣을 ${noun}을 고르세요.`) : onPick((items ?? []).filter((i) => chosen.has(i.id))))}>
      {program && (
        <div className="erd-pickprog">
          <input className="inp" aria-label="프로그램 코드" placeholder="프로그램 코드: 그 프로그램의 테이블을 모두 고릅니다" value={code}
            onChange={(e) => setCode(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
              e.preventDefault()
              void byProgram()
            }} />
          <button type="button" className="btn sm" disabled={!items} onClick={() => void byProgram()}>고르기</button>
        </div>
      )}
      {program && <p className="meta" role="status">{said}</p>}
      <input className="inp" aria-label="찾기" placeholder="코드나 이름" autoFocus value={q} onChange={(e) => setQ(e.target.value)} />
      {failed && <p className="error">{failed}</p>}
      {!items && !failed && <p className="meta">불러오는 중…</p>}
      {items && items.length === 0 && <p className="meta">더 넣을 {noun}이 없습니다.</p>}
      <ul className="erd-pick">
        {shown.map((i) => (
          <li key={i.id}>
            <label><input type="checkbox" checked={chosen.has(i.id)} onChange={() => toggle(i.id)} /> <span className="mono">{i.code}</span> {i.name}</label>
          </li>
        ))}
      </ul>
    </Dialog>
  )
}
