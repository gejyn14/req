import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router'
import { api, ApiError } from '../api/http'
import type { ItemDto, ItemRef, LinkView } from '../api/types'
import { loadTargets } from '../lookups'
import type { Meta } from '../meta'
import { attrEditors, CARDINALITIES, CRUD, itemLinks, linkOptions, withAttr, withCrud, type ItemLink, type LinkOption } from './linkOptions'
import { TraceTree } from './TraceTree'
import { useTrace, type TrailStep } from './useTrace'

const MAX_OPTIONS = 30
const errorText = (e: unknown) => (e instanceof ApiError ? e.message : '요청을 처리하지 못했습니다.')

export interface LinksTabProps {
  item: ItemDto
  /** The links the item's store holds (they follow the socket). */
  links: LinkView[]
  meta: Meta
  projectId: number
  /** 연결 보기 starts here (a chip's item), else at the item. */
  traceRoot?: number
  /** 열기 on a node. */
  onOpen: (ref: ItemRef) => void
}

/** 연결: the item's links (add, remove, CRUD and ERD attributes), then 연결 보기 from it, hop by hop. */
export function LinksTab({ item, links, meta, projectId, traceRoot, onOpen }: LinksTabProps) {
  const mine = useMemo(() => itemLinks(meta, links, item.id), [meta, links, item.id])
  // The trace follows link changes: their ids and attributes.
  const signature = mine.map((l) => `${l.link.id}:${JSON.stringify(l.link.attrs)}`).join(',')
  const t = useTrace(traceRoot ?? item.id, [], signature)
  return (
    <div className="linkstab">
      <LinkEditor item={item} meta={meta} projectId={projectId} mine={mine} />
      <TraceTree trace={t.trace} meta={meta} trail={t.nav.trail} depth={t.depth} onDepth={t.setDepth} onReroot={t.reroot} onOpen={onOpen}
        onBack={t.back} error={t.error}
        actions={<Link className="btn ghost sm" to={`/items/${t.nav.root}/trace`} state={{ trail: t.nav.trail satisfies TrailStep[] }}>전체 화면</Link>} />
    </div>
  )
}

function LinkEditor({ item, meta, projectId, mine }: { item: ItemDto; meta: Meta; projectId: number; mine: ItemLink[] }) {
  const options = useMemo(() => linkOptions(meta, item.type), [meta, item.type])
  const [key, setKey] = useState(options[0]?.key ?? '')
  const option = options.find((o) => o.key === key) ?? options[0]
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [target, setTarget] = useState<ItemDto | null>(null)
  const [query, setQuery] = useState('')

  const add = async () => {
    if (!option || !target) return
    setBusy(true)
    setError(null)
    try {
      const [fromId, toId] = option.dir === 'out' ? [item.id, target.id] : [target.id, item.id]
      await api.post('/api/links', { type: option.type, fromId, toId, attrs: {} })
      setTarget(null)
      setQuery('')
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }

  const run = async (f: () => Promise<unknown>) => {
    setError(null)
    try {
      await f()
    } catch (e) {
      setError(errorText(e))
    }
  }

  return (
    <section className="linkedit" aria-label="연결 편집">
      {options.length === 0 ? <p className="meta">이 항목에 걸 수 있는 연결이 없습니다.</p> : (
        <div className="linkadd">
          <select className="sel" aria-label="연결 종류" value={option?.key ?? ''} onChange={(e) => {
            setKey(e.target.value)
            setTarget(null)
            setQuery('')
          }}>
            {options.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
          </select>
          {option && (
            <TargetPicker key={option.key} projectId={projectId} option={option} item={item} taken={takenBy(meta, mine, option)} query={query}
              onQuery={(q) => {
                setQuery(q)
                setTarget(null)
              }}
              onPick={(it) => {
                setTarget(it)
                setQuery(it.code)
              }} />
          )}
          <button type="button" className="btn primary sm" disabled={!target || busy} onClick={() => void add()}>연결 추가</button>
        </div>
      )}
      {error && <p className="error" role="alert">{error}</p>}
      {mine.length === 0 ? <p className="meta">연결이 없습니다.</p> : (
        <ul className="linklist" aria-label="이 항목의 연결">
          {mine.map((l) => (
            <li key={l.link.id}>
              <span className="tvia">{l.label}</span>
              <span className="tcode">{l.other.code}</span>
              {l.other.name && <span className="tname">{l.other.name}</span>}
              <AttrEditor l={l} onSave={(attrs) => void run(() => api.patch(`/api/links/${l.link.id}`, { attrs }))} />
              <div className="grow" />
              <button type="button" className="btn ghost sm" aria-label={`${l.other.code} 연결 삭제`}
                onClick={() => void run(() => api.del(`/api/links/${l.link.id}`))}>삭제</button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

/** The link's attributes, where it takes any: CRUD on 프로그램 → 테이블 사용; cardinality and label on ERD 관계. */
function AttrEditor({ l, onSave }: { l: ItemLink; onSave: (attrs: Record<string, unknown>) => void }) {
  const kinds = attrEditors(l.link.type, l.link.from.type, l.link.to.type)
  const attrs = l.link.attrs ?? {}
  const label = String(attrs.label ?? '')
  const [draft, setDraft] = useState(label)
  useEffect(() => setDraft(label), [label])
  if (!kinds.length) return null
  const crud = String(attrs.crud ?? '').toUpperCase()
  return (
    <span className="attrs">
      {kinds.includes('crud') && CRUD.map((c) => (
        <label key={c} className="icheck">
          <input type="checkbox" aria-label={`${l.other.code} ${c}`} checked={crud.includes(c)}
            onChange={(e) => onSave(withCrud(attrs, c, e.target.checked))} />
          {c}
        </label>
      ))}
      {kinds.includes('cardinality') && (
        <select className="sel sm" aria-label={`${l.other.code} 관계 유형`} value={String(attrs.cardinality ?? '')}
          onChange={(e) => onSave(withAttr(attrs, 'cardinality', e.target.value))}>
          <option value="">(없음)</option>
          {CARDINALITIES.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
      )}
      {kinds.includes('label') && (
        <input className="inp sm" aria-label={`${l.other.code} 관계명`} value={draft} placeholder="관계명"
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => draft !== label && onSave(withAttr(attrs, 'label', draft))}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault()
              if (draft !== label) onSave(withAttr(attrs, 'label', draft))
            }
          }} />
      )}
    </span>
  )
}

/** The other ends the item already has this link with (either direction for an undirected type). */
function takenBy(meta: Meta, mine: ItemLink[], option: LinkOption): Set<number> {
  const lateral = meta.linkTypes.find((t) => t.code === option.type)?.lateral ?? false
  return new Set(mine.filter((l) => l.link.type === option.type && (lateral || l.dir === option.dir)).map((l) => l.other.id))
}

/**
 * The other end, found by code or name among the live items of its type (loaded once per type and shared, until the
 * search of Task 16); not the item itself, nor one it already has this link with.
 */
function TargetPicker({ projectId, option, item, taken, query, onQuery, onPick }: {
  projectId: number
  option: LinkOption
  item: ItemDto
  /** The items this link would repeat. */
  taken: ReadonlySet<number>
  query: string
  onQuery: (q: string) => void
  onPick: (it: ItemDto) => void
}) {
  const [items, setItems] = useState<ItemDto[] | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const [hi, setHi] = useState(0)
  useEffect(() => {
    let live = true
    loadTargets(projectId, option.otherType).then((list) => live && setItems(list), (e) => live && setFailed(errorText(e)))
    return () => {
      live = false
    }
  }, [projectId, option.otherType])
  const q = query.trim().toLowerCase()
  const matches = !q || !items ? [] : items.filter((it) => it.id !== item.id && !taken.has(it.id)
    && (it.code.toLowerCase().includes(q) || (it.name ?? '').toLowerCase().includes(q))).slice(0, MAX_OPTIONS)
  const listId = `targets-${option.key}`
  const pick = (it: ItemDto | undefined) => {
    if (!it) return
    onPick(it)
    setOpen(false)
  }
  return (
    <div className="picker">
      <input className="inp" role="combobox" aria-label="연결할 항목" aria-expanded={open && matches.length > 0} aria-controls={listId}
        aria-autocomplete="list" placeholder={items ? '코드나 이름' : '불러오는 중…'} value={query}
        onChange={(e) => {
          onQuery(e.target.value)
          setOpen(true)
          setHi(0)
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault()
            setOpen(true)
            setHi((h) => Math.max(0, Math.min(matches.length - 1, h + (e.key === 'ArrowDown' ? 1 : -1))))
          } else if (e.key === 'Enter') {
            e.preventDefault()
            pick(matches[hi])
          } else if (e.key === 'Escape' && open) {
            e.stopPropagation()
            setOpen(false)
          }
        }} />
      {failed && <span className="ierr" role="alert">{failed}</span>}
      {open && q && (
        <ul id={listId} className="gchoices pickerlist" role="listbox" aria-label="찾은 항목" onMouseDown={(e) => e.preventDefault()}>
          {matches.length === 0 && <li className="empty">{items ? '일치하는 항목이 없습니다' : '불러오는 중…'}</li>}
          {matches.map((it, i) => (
            <li key={it.id} role="option" aria-selected={i === hi} className={i === hi ? 'hi' : undefined} onMouseEnter={() => setHi(i)}
              onClick={() => pick(it)}>
              <span className="tcode">{it.code}</span> {it.name}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
