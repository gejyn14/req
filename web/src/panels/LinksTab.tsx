import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router'
import { erdLink } from '../erd/erdLink'
import { api, ApiError } from '../api/http'
import type { ResolvedLink } from '../api/links'
import type { BatchResult, ItemDto, ItemRef, SessionUser } from '../api/types'
import type { BizItem } from '../biz/BizContext'
import { isImeKey } from '../keymap'
import { HitLabel } from '../search/hits'
import { useSearch } from '../search/useSearch'
import type { Meta } from '../meta'
import { canCreate, canEdit } from '../permissions'
import { attrEditors, CARDINALITIES, CRUD, itemLinks, linkOptions, withAttr, withCrud, type ItemLink, type LinkOption } from './linkOptions'
import { useSuggestions, WHY, type LinkSuggestion } from './linkSuggest'
import { seenBefore } from './seen'
import { quickFor } from './makeLinked'
import { QuickMake } from './QuickMake'
import { attrText, TraceTree } from './TraceTree'
import { useTrace, type TrailStep } from './useTrace'

/** The picker asks the search for this many, then drops the item itself and what it already has. */
const PICK_LIMIT = 50
const errorText = (e: unknown) => (e instanceof ApiError ? e.message : '요청을 처리하지 못했습니다.')

export interface LinksTabProps {
  item: ItemDto
  /** The links the item's store holds (they follow the socket). */
  links: ResolvedLink[]
  meta: Meta
  projectId: number
  /** The signed-in user (null: not known yet): only one who may edit the item changes its links here. */
  me: SessionUser | null
  /** The project's 업무, to name a suggestion's. */
  bizList?: BizItem[]
  /** 연결 보기 starts here (a chip's item), else at the item. */
  traceRoot?: number
  /** 열기 on a node. */
  onOpen: (ref: ItemRef) => void
}

/**
 * 연결: the item's links (add, remove, CRUD and ERD attributes, for one who may edit the item; the other end made new
 * when its content is a document), the items its text mentions and the texts that mention it, then 연결 보기 from it,
 * hop by hop. The server takes a link change from one who may edit either end; here the item shown decides.
 */
export function LinksTab({ item, links, meta, projectId, me, bizList = [], traceRoot, onOpen }: LinksTabProps) {
  const mine = useMemo(() => itemLinks(meta, links, item.id), [meta, links, item.id])
  // The trace follows link changes: their ids and attributes.
  const signature = mine.map((l) => `${l.link.id}:${JSON.stringify(l.link.attrs)}`).join(',')
  const t = useTrace(traceRoot ?? item.id, [], signature)
  return (
    <div className="linkstab">
      <LinkEditor item={item} meta={meta} projectId={projectId} mine={mine} bizList={bizList} me={me} onOpen={onOpen}
        editable={me !== null && canEdit(me, item.type, item.bizId, item.createdBy)} />
      <Mentions item={item} meta={meta} onOpen={onOpen} />
      <TraceTree trace={t.trace} meta={meta} trail={t.nav.trail} depth={t.depth} onDepth={t.setDepth} onReroot={t.reroot} onOpen={onOpen}
        onBack={t.back} error={t.error}
        actions={<Link className="btn ghost sm" to={`/items/${t.nav.root}/trace`} state={{ trail: t.nav.trail satisfies TrailStep[] }}>전체 화면</Link>} />
    </div>
  )
}

function LinkEditor({ item, meta, projectId, mine, bizList, me, onOpen, editable }: {
  item: ItemDto
  meta: Meta
  projectId: number
  mine: ItemLink[]
  bizList: BizItem[]
  me: SessionUser | null
  onOpen: (ref: ItemRef) => void
  /** May add and remove the item's links and set their attributes. */
  editable: boolean
}) {
  const options = useMemo(() => linkOptions(meta, item.type), [meta, item.type])
  const [key, setKey] = useState(options[0]?.key ?? '')
  const option = options.find((o) => o.key === key) ?? options[0]
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [target, setTarget] = useState<ItemRef | null>(null)
  const [query, setQuery] = useState('')

  const link = async (other: ItemRef): Promise<boolean> => {
    if (!option) return false
    setBusy(true)
    setError(null)
    try {
      const [fromId, toId] = option.dir === 'out' ? [item.id, other.id] : [other.id, item.id]
      await api.post('/api/links', { type: option.type, fromId, toId, attrs: {} })
      return true
    } catch (e) {
      setError(errorText(e))
      return false
    } finally {
      setBusy(false)
    }
  }
  const add = async () => {
    if (target && (await link(target))) {
      setTarget(null)
      setQuery('')
    }
  }
  // A 프로세스명세서 is written after its requirement: the name typed makes one in the item's 업무, linked and opened.
  const other = option ? meta.itemTypes.find((t) => t.code === option.otherType) : undefined
  const makes = other?.body === 'DOCUMENT' && me !== null && canCreate(me, other.code, item.bizId)
  const make = async () => {
    const name = query.trim()
    if (!other || !name) return
    setBusy(true)
    setError(null)
    let made: ItemDto | undefined
    try {
      const r = await api.post<BatchResult & { changed: ItemDto[] }>(`/api/projects/${projectId}/batch`,
        { creates: [{ type: other.code, values: item.bizId === null ? { name } : { name, biz: item.bizId } }] })
      made = r.changed.find((d) => d.id === r.createdIds[0])
      if (!made) setError(r.rejected[0]?.message ?? '새 항목을 만들지 못했습니다.')
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
    if (!made) return
    const ref: ItemRef = { id: made.id, type: made.type, code: made.code, name: made.name, origin: made.origin, status: made.status, bizId: made.bizId }
    if (await link(ref)) {
      setQuery('')
      onOpen(ref)
    }
  }
  const taken = option ? takenBy(meta, mine, option) : new Set<number>()
  const removable = useRemovable(item.id, me, editable, mine.map((l) => l.link.id).join(','))

  const run = async (f: () => Promise<unknown>) => {
    setError(null)
    try {
      await f()
    } catch (e) {
      setError(errorText(e))
    }
  }
  const quick = quickFor(item, me)

  return (
    <section className="linkedit" aria-label="연결 편집">
      <OwnLinks mine={mine} editable={editable} removable={removable}
        onAttrs={(l, attrs) => void run(() => api.patch(`/api/links/${l.link.id}`, { attrs }))}
        onRemove={(l) => void run(() => api.del(`/api/links/${l.link.id}`))} />
      {quick && <div className="linkquick"><QuickMake projectId={projectId} item={item} quick={quick} onMade={onOpen} /></div>}
      {!editable ? null : options.length === 0 ? <p className="meta">이 항목에 걸 수 있는 연결이 없습니다.</p> : (
        <div className="linkadd">
          <select className="sel" aria-label="연결 종류" value={option?.key ?? ''} onChange={(e) => {
            setKey(e.target.value)
            setTarget(null)
            setQuery('')
          }}>
            {options.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
          </select>
          {option && (
            <TargetPicker key={option.key} projectId={projectId} option={option} item={item} taken={taken} query={query}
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
          {makes && (
            <button type="button" className="btn sm" disabled={!query.trim() || target !== null || busy} title="적은 이름으로 새로 만들어 연결하고 엽니다"
              onClick={() => void make()}>새 {other.label}</button>
          )}
        </div>
      )}
      {editable && option && (
        <Suggestions key={option.key} itemId={item.id} option={option} meta={meta} bizList={bizList} taken={taken} busy={busy}
          again={mine.map((l) => l.link.id).join(',')} onLink={link} />
      )}
      {error && <p className="error" role="alert">{error}</p>}
    </section>
  )
}

/** The item's links, before anything to add: what is already joined is what one comes to the tab to see (F20). */
function OwnLinks({ mine, editable, removable, onAttrs, onRemove }: {
  mine: ItemLink[]
  editable: boolean
  removable: (linkId: number) => boolean
  onAttrs: (l: ItemLink, attrs: Record<string, unknown>) => void
  onRemove: (l: ItemLink) => void
}) {
  return (
    <>
      {mine.length === 0 ? <p className="meta">연결이 없습니다.</p> : (
        <ul className="linklist" aria-label="이 항목의 연결">
          {mine.map((l) => (
            <li key={l.link.id}>
              <span className="tvia">{l.label}{!editable && attrText(l.link.attrs ?? {})}</span>
              <span className="tcode">{l.other.code}</span>
              {l.other.name && <span className="tname">{l.other.name}</span>}
              <ErdLink item={l.other} />
              {editable && (
                <>
                  <AttrEditor l={l} onSave={(attrs) => onAttrs(l, attrs)} />
                  <div className="grow" />
                  {removable(l.link.id) && (
                    <button type="button" className="btn ghost sm" aria-label={`${l.other.code} 연결 삭제`}
                      onClick={() => onRemove(l)}>삭제</button>
                  )}
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </>
  )
}

/** ERD에서 보기 on a linked 테이블 or 엔터티. */
function ErdLink({ item }: { item: { id: number; type: string; code: string } }) {
  const to = erdLink(item)
  return to && <Link className="btn ghost sm" to={to} aria-label={`${item.code} ERD에서 보기`}>ERD</Link>
}

/**
 * Whether the user may remove a link of the item. A 현업 removes only the links they made (the server holds the same
 * rule), so theirs are asked for again whenever the item's links change; until they come, none. Others: every link.
 */
function useRemovable(itemId: number, me: SessionUser | null, editable: boolean, linkIds: string): (linkId: number) => boolean {
  const asks = editable && me?.role === 'BUSINESS'
  const [made, setMade] = useState<ReadonlySet<number>>(new Set())
  useEffect(() => {
    if (!asks) return
    let live = true
    api.get<{ ids: number[] }>(`/api/items/${itemId}/links/mine`).then((r) => live && setMade(new Set(r.ids)), () => {})
    return () => {
      live = false
    }
  }, [asks, itemId, linkIds])
  if (!asks) return () => true
  return (id) => made.has(id)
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
            if (e.key === 'Enter' && !isImeKey(e)) {
              e.preventDefault()
              if (draft !== label) onSave(withAttr(attrs, 'label', draft))
            }
          }} />
      )}
    </span>
  )
}

/**
 * 추천 under 연결 추가: the likely other ends of the chosen link, each with why (req.search.LinkRanking), one click to link.
 * One just linked leaves the list at once; the list is asked again when the item's links change (`again`).
 */
/** How many suggestions show before 더 보기. */
const SUGGESTED = 3

function Suggestions({ itemId, option, meta, bizList, taken, busy, again, onLink }: {
  itemId: number
  option: LinkOption
  meta: Meta
  bizList: BizItem[]
  taken: ReadonlySet<number>
  busy: boolean
  again: string
  onLink: (other: ItemRef) => Promise<boolean>
}) {
  const { list, error, drop } = useSuggestions(itemId, option, again)
  const [all, setAll] = useState(false)
  // F20: the item seen just before is most often the one to join, so it leads when it fits the link.
  const [seen] = useState(() => {
    const s = seenBefore(itemId)
    return s && s.type === option.otherType ? s : null
  })
  const typeLabel = (type: string) => meta.itemTypes.find((t) => t.code === type)?.label ?? type
  const bizName = (id: number | null) => bizList.find((b) => b.id === id)?.name
  const found = (list ?? []).filter((s) => !taken.has(s.item.id))
  const lead = list !== null && seen && !taken.has(seen.id) ? seen : null
  const ordered: (LinkSuggestion & { seen?: boolean })[] = lead
    ? [{ item: lead, score: 1, why: found.find((s) => s.item.id === lead.id)?.why ?? [], seen: true }, ...found.filter((s) => s.item.id !== lead.id)]
    : found
  const shown = all ? ordered : ordered.slice(0, SUGGESTED)
  const pick = async (s: LinkSuggestion) => {
    if (await onLink(s.item)) drop(s.item.id)
  }
  return (
    <section className="suggest" aria-label="추천">
      <h4>추천</h4>
      {error && <p className="error" role="alert">{error}</p>}
      {!error && list === null && <p className="meta">추천을 찾는 중…</p>}
      {!error && list !== null && ordered.length === 0 && <p className="meta">추천할 항목이 없습니다. 위에서 코드나 이름으로 찾으세요.</p>}
      {shown.length > 0 && (
        <ul className="suggestlist" aria-label="추천 항목">
          {shown.map((s) => (
            <li key={s.item.id}>
              <span className="pill">{typeLabel(s.item.type)}</span>
              <span className="tcode">{s.item.code}</span>
              <span className="tname">{s.item.name}</span>
              <span className="nmeta">{[s.seen && '방금 본 항목', bizName(s.item.bizId), ...s.why.map((w) => WHY[w])].filter(Boolean).join(' · ')}</span>
              <button type="button" className="btn sm" aria-label={`${s.item.code} 연결`} disabled={busy} onClick={() => void pick(s)}>연결</button>
            </li>
          ))}
        </ul>
      )}
      {!all && ordered.length > SUGGESTED && (
        <button type="button" className="btn ghost sm" onClick={() => setAll(true)}>더 보기 ({ordered.length - SUGGESTED})</button>
      )}
    </section>
  )
}

/** One end of a mention (req.mention.MentionIndex.Ref): the other item, and the field of the text that holds it. */
interface MentionRef {
  item: ItemRef
  field: string
  fieldLabel: string
}

/**
 * 본문에서 언급 and 언급된 곳 (GET /api/items/{id}/mentions): asked again when the item changes; each list shows only when
 * it has a row. A mention is not a link: it changes no 영향, and 연결 추가's 추천 offers to make it one.
 */
function Mentions({ item, meta, onOpen }: { item: ItemDto; meta: Meta; onOpen: (ref: ItemRef) => void }) {
  const [view, setView] = useState<{ mentions: MentionRef[]; mentionedBy: MentionRef[] } | null>(null)
  useEffect(() => {
    let live = true
    api.get<{ mentions: MentionRef[]; mentionedBy: MentionRef[] }>(`/api/items/${item.id}/mentions`).then((v) => live && setView(v), () => {})
    return () => {
      live = false
    }
  }, [item.id, item.version])
  const typeLabel = (type: string) => meta.itemTypes.find((t) => t.code === type)?.label ?? type
  const list = (title: string, refs: MentionRef[]) => refs.length > 0 && (
    <section className="mentionrefs">
      <h4>{title}</h4>
      <ul className="suggestlist" aria-label={title}>
        {refs.map((r) => (
          <li key={`${r.item.id}:${r.field}`}>
            <span className="pill">{typeLabel(r.item.type)}</span>
            <button type="button" className="tgo" onClick={() => onOpen(r.item)}>
              <span className="tcode">{r.item.code}</span>
              <span className="tname">{r.item.name}</span>
            </button>
            {r.item.status && <span className="tstatus">{r.item.status}</span>}
            <span className="nmeta">{r.fieldLabel}</span>
          </li>
        ))}
      </ul>
    </section>
  )
  return (
    <>
      {list('본문에서 언급', view?.mentions ?? [])}
      {list('언급된 곳', view?.mentionedBy ?? [])}
    </>
  )
}

/** The other ends the item already has this link with (either direction for an undirected type). */
function takenBy(meta: Meta, mine: ItemLink[], option: LinkOption): Set<number> {
  const lateral = meta.linkTypes.find((t) => t.code === option.type)?.lateral ?? false
  return new Set(mine.filter((l) => l.link.type === option.type && (lateral || l.dir === option.dir)).map((l) => l.other.id))
}

/**
 * The other end, found by code or name among the live items of its type through the search (debounced, at most
 * PICK_LIMIT hits); not the item itself, nor one it already has this link with.
 */
function TargetPicker({ projectId, option, item, taken, query, onQuery, onPick }: {
  projectId: number
  option: LinkOption
  item: ItemDto
  /** The items this link would repeat. */
  taken: ReadonlySet<number>
  query: string
  onQuery: (q: string) => void
  onPick: (it: ItemRef) => void
}) {
  const [open, setOpen] = useState(false)
  const [hi, setHi] = useState(0)
  const { result, pending, error } = useSearch(projectId, query, { types: [option.otherType], limit: PICK_LIMIT, comments: false, enabled: open })
  const q = query.trim()
  const matches = !q || !result ? [] : result.items.filter((h) => h.item.id !== item.id && !taken.has(h.item.id))
  const listId = `targets-${option.key}`
  const pick = (h: (typeof matches)[number] | undefined) => {
    if (!h || pending) return
    onPick(h.item)
    setOpen(false)
  }
  return (
    <div className="picker">
      <input className="inp" role="combobox" aria-label="연결할 항목" aria-expanded={open && matches.length > 0} aria-controls={listId}
        aria-autocomplete="list" placeholder="코드나 이름" value={query}
        onChange={(e) => {
          onQuery(e.target.value)
          setOpen(true)
          setHi(0)
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={(e) => {
          if (isImeKey(e)) return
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
      {error && <span className="ierr" role="alert">{error}</span>}
      {open && q && (
        <ul id={listId} className="gchoices pickerlist" role="listbox" aria-label="찾은 항목" onMouseDown={(e) => e.preventDefault()}>
          {matches.length === 0 && <li className="empty">{pending || !result ? '검색 중…' : '일치하는 항목이 없습니다'}</li>}
          {matches.map((h, i) => (
            <li key={h.item.id} role="option" aria-selected={i === hi} className={i === hi ? 'hi' : undefined} onMouseEnter={() => setHi(i)}
              onClick={() => pick(h)}>
              <HitLabel hit={h} q="" />
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
