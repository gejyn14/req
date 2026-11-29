import { createContext, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router'
import { erdLink } from '../erd/erdLink'
import type { DevSpec, ImpactReason, ItemDto, ItemLabel, ShownChange, SpecItem, SpecSection, SpecVia } from '../api/types'
import { useSignedIn } from '../auth/AuthContext'
import { baselineDocumentPage, type BaselineView } from '../baseline/api'
import { StoredDrawing } from '../drawing/Stage'
import type { Element as DrawingElement } from '../drawing/model'
import type { BizItem } from '../biz/BizContext'
import { commentApi } from '../comments/api'
import { Composer } from '../comments/Composer'
import { cellText, isEmpty, makeCellContext, rawValue, type CellContext } from '../grid/cells'
import { commentField } from '../grid/commentMarks'
import { ReasonSentence, reasonText } from '../flow/ImpactReason'
import { buildColumns, originLabel, tableColumns, type ColumnDef } from '../grid/columns'
import type { ItemTypeMeta, Meta } from '../meta'
import { attrText, noteText, OriginPill } from '../panels/TraceTree'
import { platform } from '../platform'
import { RichBody } from '../richtext/RichBody'
import { DrawingViewContext } from '../richtext/drawingView'
import { IoViewContext } from '../richtext/ioView'
import { docOf, type RichNode } from '../richtext/value'
import { seoulText } from '../time'
import { Dialog } from '../ui/Dialog'
import './spec.css'

/** Names for the ids in the items' cells: 업무, people, 현행 시스템, and the items ITEM_REF values and children point to. */
export interface SpecLookups {
  bizList: BizItem[]
  users: Map<number, string>
  systems: Map<number, string>
  refs: ReadonlyMap<number, ItemLabel>
}

/** What every part of the page reads: item types, each item's columns as its own template has them, 구분, state, codes. */
interface SpecModel {
  ctx: CellContext
  type(code: string): ItemTypeMeta | undefined
  /** The columns of the type as items of the 업무 show them; none when no template came with the spec. */
  columns(type: string, bizId: number | null): ColumnDef[]
  origin(item: ItemDto): string
  impact(id: number): ImpactReason[]
  comments(id: number): number
  /** The item's open threads on the field (null: on the item). */
  threads(id: number, field: string | null): number
  code(id: number): string
  via(v: SpecVia): string
  /** The readable copy of the item's co-edited document, when it has one. */
  document(id: number): { doc: RichNode; text: string; drawing?: DrawingElement[] } | undefined
  /** An item of the page with its children; none when the page does not show it. */
  spec(id: number): SpecItem | undefined
  /** The item's children are printed in its document (an IO view of its own), so not again under it. */
  inDocument(id: number): boolean
  /** The 기준선 the page is compared with; null when none is picked. */
  baseline: BaselineView | null
  /** The item against that 기준선 when it was added, changed or is 기준선 밖 since; none when it is the same. */
  since(id: number): ShownChange | undefined
  /** A parent's child rows that 기준선 kept and that are gone now. */
  gone(parentId: number): ItemLabel[]
}

const NO_ROWS: ItemLabel[] = []

const templateKey = (type: string, bizId: number | null) => `${type}:${bizId ?? ''}`

function specModel(spec: DevSpec, meta: Meta, lookups: SpecLookups): SpecModel {
  const types = new Map(meta.itemTypes.map((t) => [t.code, t]))
  const linkTypes = new Map(meta.linkTypes.map((t) => [t.code, t]))
  const templates = new Map(spec.templates.map((t) => [templateKey(t.template.type, t.bizId), t.template]))
  const columns = new Map<string, ColumnDef[]>()
  const reqLinked = new Set(spec.reqLinked)
  const codes = new Map<number, string>()
  const shown = new Map<number, SpecItem>()
  for (const s of [spec.root, ...spec.sections.flatMap((x) => x.items)]) {
    if (!shown.has(s.item.id) || s.children.length) shown.set(s.item.id, s)
    codes.set(s.item.id, s.item.code)
    for (const c of s.children) codes.set(c.id, c.code)
  }
  const code = (id: number) => codes.get(id) ?? `#${id}`
  return {
    ctx: makeCellContext({ kind: 'DELIVERABLE', meta, links: [], ...lookups }),
    type: (c) => types.get(c),
    columns(type, bizId) {
      const k = templateKey(type, bizId)
      let cols = columns.get(k)
      if (!cols) {
        const t = templates.get(k)
        cols = t ? buildColumns(meta, t, type, bizId) : []
        columns.set(k, cols)
      }
      return cols
    },
    origin: (it) => originLabel(types.get(it.type)?.kind ?? 'DELIVERABLE', it.origin, reqLinked.has(it.id) ? 1 : 0),
    impact: (id) => spec.impact[String(id)] ?? [],
    comments: (id) => spec.openComments[String(id)] ?? 0,
    threads: (id, field) => spec.openThreads?.[String(id)]?.[field ?? '_row'] ?? 0,
    code,
    document: (id) => spec.documents?.[String(id)],
    spec: (id) => shown.get(id),
    inDocument: (id) => {
      const doc = spec.documents?.[String(id)]?.doc
      const views = (n: RichNode): boolean =>
        (n.type === 'screenIo' && (n.attrs?.screen == null || n.attrs.screen === id)) || (n.content ?? []).some(views)
      return !!doc && views(doc)
    },
    baseline: spec.baseline?.baseline ?? null,
    since: (id) => spec.baseline?.items[String(id)],
    gone: (id) => spec.baseline?.gone[String(id)] ?? NO_ROWS,
    via(v) {
      const lt = linkTypes.get(v.type)
      const label = (v.up && !lt?.lateral ? lt?.reverseLabel : lt?.forwardLabel) ?? v.type
      return `${label}${attrText(v.attrs)}${v.through === null ? '' : ` (${code(v.through)})`}`
    },
  }
}

/** The ids the items' cells name by id (ITEM_REF values, a linked child's parent): what the lookups' refs need. */
export function specRefIds(spec: DevSpec): number[] {
  const refKeys = new Set(spec.templates.flatMap((t) => t.template.fields.filter((f) => f.type === 'ITEM_REF').map((f) => f.key)))
  const ids = new Set<number>()
  const note = (it: ItemDto) => {
    for (const k of refKeys) {
      const v = it.fields[k]
      if (typeof v === 'number') ids.add(v)
    }
  }
  for (const s of [spec.root, ...spec.sections.flatMap((x) => x.items)]) {
    note(s.item)
    if (s.item.parentId !== null) ids.add(s.item.parentId)
    s.children.forEach(note)
  }
  return [...ids]
}

/** The core cells a card states in one line, as the grid shows them. */
const FACTS: ColumnDef[] = [
  { key: 'parent', label: '상위 항목', kind: 'core', readOnly: true, required: false, width: 0 },
  { key: 'biz', label: '업무', kind: 'core', readOnly: true, required: false, width: 0 },
  { key: 'system', label: '현행 시스템', kind: 'core', readOnly: true, required: false, width: 0 },
  { key: 'owner', label: '담당자', kind: 'core', readOnly: true, required: false, width: 0 },
]
const [, , , OWNER] = FACTS

/**
 * 개발 명세 as a document: the requirements the item realizes, the item with its fields and children, then what it uses,
 * tests or maps in full, and last what uses it, listed. Every field is labelled by its item's own template; each item
 * shows its 구분, status, open 영향확인 (reasons on hover) and open comments. Read-only: a code opens that item's 명세,
 * 열기 the item itself.
 */
export function DevSpecView({ spec, meta, lookups, actions, onAsked }: {
  spec: DevSpec
  meta: Meta
  lookups: SpecLookups
  actions?: ReactNode
  /** After a 질문 is saved: the page reads the spec again, its comment counts with it. */
  onAsked?: () => void
}) {
  const m = useMemo(() => specModel(spec, meta, lookups), [spec, meta, lookups])
  const [asking, setAsking] = useState<AskTarget | null>(null)
  const [asked, setAsked] = useState<AskTarget | null>(null)
  useEffect(() => {
    if (performance.getEntriesByName('spec:first-section').length === 0) {
      requestAnimationFrame(() => setTimeout(() => performance.mark('spec:first-section'), 0))
    }
  }, [])
  const root = spec.root.item
  const above = spec.sections.filter((s) => s.part === 'ABOVE')
  const rest = spec.sections.filter((s) => s.part !== 'ABOVE')
  const rootDoc = m.document(root.id)
  const parts = [
    ...above.map((s) => ({ id: sectionId(s), label: sectionLabel(s, m), count: s.items.length })),
    { id: ROOT_ID, label: root.code, count: null },
    ...(rootDoc ? [{ id: ROOT_DOC_ID, label: '문서', count: null }] : []),
    ...(rootDoc && holds(rootDoc.doc, 'screenDrawing') ? [{ id: ROOT_DRAWING_ID, label: '그림', count: null }] : []),
    ...rest.map((s) => ({ id: sectionId(s), label: sectionLabel(s, m), count: s.items.length })),
  ]
  return (
    <article className="page specpage" aria-label="개발 명세">
      <div className="specbar">
        <span className="meta">개발 명세</span>
        <nav className="spectoc" aria-label="목차">
          <ol>
            {parts.map((p) => (
              <li key={p.id}>
                <a href={`#${p.id}`} onClick={(e) => {
                  e.preventDefault()
                  document.getElementById(p.id)?.scrollIntoView({ block: 'start' })
                }}>
                  {p.label}{p.count !== null && <> <span className="count">{p.count.toLocaleString('ko-KR')}</span></>}
                </a>
              </li>
            ))}
          </ol>
        </nav>
        {actions}
        <Link className="btn ghost sm" to={`/items/${root.id}/trace`}>연결 보기</Link>
        <Link className="btn ghost sm" to={`/items/${root.id}`}>열기</Link>
        <button type="button" className="btn sm" onClick={() => platform.print()}>인쇄</button>
      </div>
      {m.baseline && <SinceLine spec={spec} m={m} />}
      {asked && (
        <p className="specasked" role="status">
          {asked.code}{asked.label ? ` ${asked.label}` : ''}에 질문을 남겼습니다.{' '}
          <Link to={`/items/${asked.itemId}?tab=comments`}>댓글 보기</Link>
        </p>
      )}
      <AskContext.Provider value={setAsking}>
        {above.map((s) => <Section key={`${s.part}:${s.type}`} s={s} m={m} />)}
        <section id={ROOT_ID} className="specroot" aria-label={`${root.code} ${root.name ?? ''}`.trim()}>
          <div className="specline">
            <p className="meta">{m.type(root.type)?.label ?? root.type}</p>
            <div className="grow" />
            <Ask target={{ ...askOf(root), field: null, label: null }} open={m.threads(root.id, null)} />
          </div>
          <h2><span className="tcode">{root.code}</span> <Named item={root} m={m} /></h2>
          <div className="specline">
            <Badges item={root} m={m} />
            <Facts item={root} m={m} />
            <span className="meta">수정 {seoulText(root.updatedAt)}</span>
          </div>
          <Reasons id={root.id} m={m} />
          <Fields item={root} m={m} root />
          {!m.inDocument(root.id) && <Children parent={root} rows={spec.root.children} m={m} />}
        </section>
        {rest.map((s) => <Section key={`${s.part}:${s.type}`} s={s} m={m} />)}
      </AskContext.Provider>
      {asking && (
        <AskDialog target={asking} onClose={() => setAsking(null)} onAsked={() => {
          setAsked(asking)
          setAsking(null)
          onAsked?.()
        }} />
      )}
    </article>
  )
}

const ROOT_ID = 'spec-root'
const ROOT_DOC_ID = 'spec-root-doc'
const ROOT_DRAWING_ID = 'spec-root-drawing'

/** The document has a node of the type. */
const holds = (n: RichNode, type: string): boolean => n.type === type || (n.content ?? []).some((c) => holds(c, type))
const sectionId = (s: SpecSection) => `spec-${s.part.toLowerCase()}-${s.type.toLowerCase()}`

function sectionLabel(s: SpecSection, m: SpecModel): string {
  const t = m.type(s.type)
  return s.part === 'USED_BY' ? `${t?.label ?? s.type} · 사용처` : t?.label ?? s.type
}

/** What a 질문 is on: an item, or one of its fields. */
interface AskTarget {
  itemId: number
  code: string
  /** The comment's field (a cell's address), or null for the item. */
  field: string | null
  /** The field's label, for the title; null for the item. */
  label: string | null
  /** Who hears of a new thread without @: the item's 담당 and the one who made it. */
  ownerId: number | null
  createdBy: number
}

const AskContext = createContext<((t: AskTarget) => void) | null>(null)

const askName = (t: AskTarget) => `${t.code}${t.label ? ` ${t.label}` : ''} 질문`

const askOf = (item: ItemDto) => ({ itemId: item.id, code: item.code, ownerId: item.ownerId, createdBy: item.createdBy })

/**
 * 질문: starts a comment thread on the item or the field, from the page (F27). Where threads are open already it says how
 * many and opens those on the item's 댓글, so a reader answers there instead of asking again (W1 finding 7): one open
 * thread with its reply box open, more as the tab's list of just them (D1 concern 4).
 */
function Ask({ target, open }: { target: AskTarget; open: number }) {
  const ask = useContext(AskContext)
  if (!ask) return null
  if (open > 0) {
    const at = encodeURIComponent(target.field ?? '_row')
    return <Link className="btn ghost sm specask" aria-label={`${askName(target)} ${open}`} to={`/items/${target.itemId}?tab=comments&open=${at}`}>질문 {open}</Link>
  }
  return <button type="button" className="btn ghost sm specask" aria-label={askName(target)} onClick={() => ask(target)}>질문</button>
}

/** The question as a new comment thread: the item's owner and creator hear of it, as of any new thread. */
function AskDialog({ target, onClose, onAsked }: { target: AskTarget; onClose: () => void; onAsked: () => void }) {
  const me = useSignedIn()
  const heardByMeOnly = me !== null && (target.ownerId === me.id || target.createdBy === me.id)
  return (
    <Dialog title={askName(target)} onClose={onClose}>
      <p className="meta">
        이 {target.field ? '칸' : '항목'}의 댓글로 남습니다. 항목을 만든 사람과 담당자에게 알림이 갑니다.{heardByMeOnly && ' BA에게 물으려면 @로 부르세요.'}
      </p>
      <Composer label="질문" submitLabel="질문 남기기" placeholder="무엇이 궁금한지 적습니다" autoFocus itemId={target.itemId}
        onCancel={onClose}
        onSubmit={async (body) => {
          await commentApi.create(target.itemId, target.field, body)
        }}
        onSaved={onAsked} />
    </Dialog>
  )
}

/** The item's open 영향확인 flags: what changed it, in the words the bell and 내 할 일 use, by whom and when. */
function Reasons({ id, m }: { id: number; m: SpecModel }) {
  const reasons = m.impact(id)
  if (reasons.length === 0) return null
  return (
    <ul className="specreasons" aria-label="영향확인 필요">
      {reasons.map((r) => (
        <li key={r.source.id}>
          <ReasonSentence r={r} code={<span className="tcode">{r.source.code}</span>} />
        </li>
      ))}
    </ul>
  )
}

function Section({ s, m }: { s: SpecSection; m: SpecModel }) {
  const t = m.type(s.type)
  const label = sectionLabel(s, m)
  return (
    <section id={sectionId(s)} className={`specsec ${s.part.toLowerCase()}`} aria-label={label}>
      <h3>{label} <span className="count">{s.items.length.toLocaleString('ko-KR')}</span></h3>
      {s.part === 'USED_BY'
        ? <UsedBy items={s.items} m={m} />
        : t?.kind === 'REQUIREMENT'
          ? <ul className="specreqs">{s.items.map((si) => <Requirement key={si.item.id} si={si} m={m} />)}</ul>
          : s.items.map((si) => <Card key={si.item.id} si={si} m={m} />)}
    </section>
  )
}

/**
 * A requirement in brief: its head, its required choices (an IT 요건's 분류), and its text (the first rich or long text
 * field of its template).
 */
function Requirement({ si, m }: { si: SpecItem; m: SpecModel }) {
  const cols = m.columns(si.item.type, si.item.bizId).filter((c) => c.kind === 'field')
  const text = cols.find((c) => c.fieldType === 'RICH_TEXT') ?? cols.find((c) => c.fieldType === 'LONG_TEXT')
  const picks = cols.filter((c) => c.fieldType === 'SELECT' && c.required)
  const empty = [...picks, ...(text ? [text] : [])].filter((c) => blankIn(c, si.item, m))
  const shown = (c: ColumnDef, base: string) => (empty.includes(c) ? `${base} blank` : base)
  return (
    <li className="specreq">
      <Head si={si} m={m} />
      {picks.length > 0 && (
        <div className={picks.every((c) => empty.includes(c)) ? 'specline blank' : 'specline'}>
          {picks.map((c) => <span key={c.key} className={shown(c, 'meta')}>{c.label} <Value col={c} item={si.item} m={m} blank="(빈 값)" /></span>)}
        </div>
      )}
      {text && <div className={shown(text, 'spectext')}><Value col={text} item={si.item} m={m} blank="(빈 값)" /></div>}
      <Missing item={si.item} cols={empty} />
    </li>
  )
}

/** Whether the field holds nothing, as Value shows it: no text, and no rich body. */
function blankIn(col: ColumnDef, item: ItemDto, m: SpecModel): boolean {
  if (col.fieldType === 'RICH_TEXT' && !isEmpty(rawValue(col, item))) return false
  return (col.key === 'originLabel' ? m.origin(item) : cellText(col, item, m.ctx)) === ''
}

/**
 * The fields an item holds nothing in, as one line that says how many and offers to fill them ("빈 칸 4 · 화면유형 · 메뉴 경로
 * · 열어서 채우기") in place of a "(빈 값)" each. On paper, where a reviewer signs off field by field, each is printed instead.
 */
function Missing({ item, cols }: { item: ItemDto; cols: ColumnDef[] }) {
  if (!cols.length) return null
  return (
    <p className="specmissing" aria-label={`${item.code} 빈 칸`}>
      <b>빈 칸 {cols.length}</b> · {cols.map((c) => c.label).join(' · ')} · <Link to={`/items/${item.id}`}>열어서 채우기</Link>
    </p>
  )
}

/** Types whose card folds to its head line until opened: a 프로그램 uses a dozen 테이블 of many 컬럼 (F28). */
const FOLDED = new Set(['TABLE'])

/** hidden="until-found" (Chromium, Edge): a folded card's text is still found by Find in page, which opens it. */
const foldsFindably = () => typeof HTMLElement !== 'undefined' && 'onbeforematch' in HTMLElement.prototype

interface Fold {
  open: boolean
  toggle: () => void
  controls: string
}

function Card({ si, m }: { si: SpecItem; m: SpecModel }) {
  const folds = FOLDED.has(si.item.type) && foldsFindably()
  const [open, setOpen] = useState(!folds)
  const body = useRef<HTMLDivElement>(null)
  const bodyId = useId()
  // React writes any truthy hidden as hidden="", so until-found is set here, before the card paints
  useLayoutEffect(() => {
    const el = body.current
    if (!el || !folds) return
    if (open) el.removeAttribute('hidden')
    else el.setAttribute('hidden', 'until-found')
  }, [folds, open])
  useEffect(() => {
    const el = body.current
    if (!el || !folds) return
    const found = () => setOpen(true)
    el.addEventListener('beforematch', found)
    return () => el.removeEventListener('beforematch', found)
  }, [folds])
  const fold = folds ? { open, toggle: () => setOpen((o) => !o), controls: bodyId } : null
  return (
    <div className={folds ? 'speccard folds' : 'speccard'}>
      <Head si={si} m={m} fold={fold} />
      <Reasons id={si.item.id} m={m} />
      <div id={bodyId} ref={body} className="specfolded">
        <div className="specbody">
          <div className="specline"><Facts item={si.item} m={m} /></div>
          <Fields item={si.item} m={m} />
          {!m.inDocument(si.item.id) && <Children parent={si.item} rows={si.children} m={m} />}
        </div>
      </div>
    </div>
  )
}

function Head({ si, m, fold }: { si: SpecItem; m: SpecModel; fold?: Fold | null }) {
  const { item } = si
  const erd = erdLink(item)
  const childType = si.children.length ? m.type(si.children[0].type)?.label ?? si.children[0].type : null
  // Against a 기준선, a folded 테이블 says on its head line that its 컬럼 changed.
  const childChanges = si.children.filter((c) => m.since(c.id)).length + m.gone(item.id).length
  return (
    <div className="spechead">
      {fold && (
        <button type="button" className="btn ghost sm specfold" aria-expanded={fold.open} aria-controls={fold.controls}
          aria-label={`${item.code} ${fold.open ? '접기' : '펼치기'}`} onClick={fold.toggle}>
          {fold.open ? '접기' : '펼치기'}
        </button>
      )}
      <Link className="tcode" to={`/items/${item.id}/spec`}>{item.code}</Link>
      {item.name && <span className="specname"><Named item={item} m={m} /></span>}
      <Badges item={item} m={m} />
      {si.via.length > 0 && <span className="specvia">{si.via.map((v) => m.via(v)).join(', ')}</span>}
      {si.via.filter((v) => noteText(v.attrs)).map((v, i) => <span key={i} className="specnote linknote" title="연결 메모">{noteText(v.attrs)}</span>)}
      {fold && !fold.open && childType && <span className="meta">{childType} {si.children.length.toLocaleString('ko-KR')}</span>}
      {childChanges > 0 && <span className="pill chg">{childType ?? '하위 항목'} 변경 {childChanges.toLocaleString('ko-KR')}</span>}
      <div className="grow" />
      <Ask target={{ ...askOf(item), field: null, label: null }} open={m.threads(item.id, null)} />
      {erd && <Link className="btn ghost sm" to={erd} aria-label={`${item.code} ERD에서 보기`}>ERD에서 보기</Link>}
      <Link className="btn ghost sm" to={`/items/${item.id}`} aria-label={`${item.code} 열기`}>열기</Link>
    </div>
  )
}

/** 구분, status and {@link State}: only those the item has. */
function Badges({ item, m }: { item: ItemDto; m: SpecModel }) {
  return (
    <>
      <OriginPill label={m.origin(item)} />
      {item.status && <span className="tstatus">{item.status}</span>}
      <State id={item.id} m={m} />
      <SinceMark id={item.id} m={m} />
    </>
  )
}

/** What the item is against the 기준선 picked: added since, changed (the cells on hover), or 기준선 밖. */
function SinceMark({ id, m }: { id: number; m: SpecModel }) {
  const s = m.since(id)
  if (!s) return null
  if (s.mark === 'ADDED') return <span className="pill new">기준선 이후 추가</span>
  if (s.mark === 'OUTSIDE') return <span className="pill cur" title="이 기준선은 이 항목의 업무를 담지 않았습니다.">기준선 밖</span>
  return <span className="pill chg">기준선 이후 변경</span>
}

/** The item's name; changed since the 기준선, marked, with the name then. */
function Named({ item, m }: { item: ItemDto; m: SpecModel }) {
  const s = m.since(item.id)
  if (!s?.before || !s.cells.includes('name')) return <>{item.name}</>
  return <span className="specchanged" title={`기준선: ${s.before.name ?? ''}`}>{item.name}</span>
}

/** Above the page while it is compared: the 기준선 and how many of its items changed since. */
function SinceLine({ spec, m }: { spec: DevSpec; m: SpecModel }) {
  const items = Object.values(spec.baseline?.items ?? {})
  const gone = Object.values(spec.baseline?.gone ?? {}).reduce((n, l) => n + l.length, 0)
  const n = (mark: ShownChange['mark']) => items.filter((s) => s.mark === mark).length
  const parts = [`변경 ${n('CHANGED')}`, `추가 ${n('ADDED')}`, ...(gone ? [`삭제된 하위 항목 ${gone}`] : []), ...(n('OUTSIDE') ? [`기준선 밖 ${n('OUTSIDE')}`] : [])]
  return (
    <p className="specsince" role="status">
      기준선 {m.baseline!.name} 이후: {items.length + gone === 0 ? '칸 값, 하위 항목, 문서와 그림에 바뀐 것이 없습니다. 연결은 비교하지 않습니다.' : parts.join(' · ')}
    </p>
  )
}

/** A cell's value as the 기준선 kept it, under the value now. */
function Was({ col, item, m }: { col: ColumnDef; item: ItemDto; m: SpecModel }) {
  const s = m.since(item.id)
  if (!s?.before || !s.cells.includes(changeAddress(col))) return null
  return <span className="specwas">기준선: {cellText(col, s.before, m.ctx) || '(빈 값)'}</span>
}

/** The address 기준선 비교 names a column's cell by: 구분 is compared by `origin`. */
const changeAddress = (c: ColumnDef) => (c.key === 'originLabel' ? 'origin' : c.key)
const changedHere = (c: ColumnDef, s: ShownChange | undefined) => !!s?.before && s.cells.includes(changeAddress(c))

/** Open 영향확인 flags, their reasons on hover, and open comments. */
function State({ id, m }: { id: number; m: SpecModel }) {
  const reasons = m.impact(id)
  const comments = m.comments(id)
  return (
    <>
      {reasons.length > 0 && <span className="specflag" title={reasons.map(reasonText).join('\n')}>영향확인 {reasons.length}</span>}
      {comments > 0 && <span className="specnote">댓글 {comments}</span>}
    </>
  )
}

function Facts({ item, m }: { item: ItemDto; m: SpecModel }) {
  const s = m.since(item.id)
  const facts = FACTS.map((c) => ({ c, v: cellText(c, item, m.ctx) })).filter(({ c, v }) => v !== '' || changedHere(c, s))
  return (
    <>
      {facts.map(({ c, v }) => changedHere(c, s) ? (
        <span key={c.key} className="meta specchanged" title={`기준선: ${cellText(c, s!.before!, m.ctx) || '(빈 값)'}`}>{c.label} {v || '(빈 값)'}</span>
      ) : <span key={c.key} className="meta">{c.label} {v}</span>)}
    </>
  )
}

const wide = (c: ColumnDef) => c.fieldType === 'RICH_TEXT' || c.fieldType === 'LONG_TEXT'

/**
 * The template's fields as label and value. The empty ones are named in one line below (Missing), so what is missing is plain
 * without a box each, unless one changed since the 기준선 or has open questions. The root's document and its drawing are where
 * the 목차 goes.
 */
function Fields({ item, m, root }: { item: ItemDto; m: SpecModel; root?: boolean }) {
  const cols = m.columns(item.type, item.bizId).filter((c) => c.kind === 'field')
  const doc = m.document(item.id)
  const s = m.since(item.id)
  if (!cols.length && !doc) return null
  const empty = cols.filter((c) => blankIn(c, item, m) && !changedHere(c, s) && !(commentField(c) !== null && m.threads(item.id, commentField(c)) > 0))
  return (
    <>
      <dl className="specfields">
        {cols.map((c) => (
          <div key={c.key} className={[wide(c) && 'wide', changedHere(c, s) && 'changed', empty.includes(c) && 'blank'].filter(Boolean).join(' ') || undefined}>
            <dt>
              {c.label}
              {commentField(c) !== null && (
                <Ask target={{ ...askOf(item), field: commentField(c), label: c.label }} open={m.threads(item.id, commentField(c))} />
              )}
            </dt>
            <dd><Value col={c} item={item} m={m} blank="(빈 값)" /><Was col={c} item={item} m={m} /></dd>
          </div>
        ))}
        {doc && (
          <div className={s?.document ? 'wide changed' : 'wide'} id={root ? ROOT_DOC_ID : undefined}>
            <dt>
              문서
              {s?.document && m.baseline && (
                <>
                  {' '}<span className="pill chg">기준선 이후 변경</span>
                  {' '}<Link className="specwaslink" to={baselineDocumentPage(m.baseline.id, item.id)}>기준선 문서 보기</Link>
                </>
              )}
            </dt>
            <dd>
              <IoViewContext.Provider value={(screen) => <IoRows screen={m.spec(screen ?? item.id)} m={m} />}>
                <DrawingViewContext.Provider value={() => (
                  <div id={root ? ROOT_DRAWING_ID : undefined}><SpecDrawing item={item} elements={doc.drawing} m={m} /></div>
                )}>
                  <RichBody doc={doc.doc} text={doc.text} label="문서" editable={false} document />
                </DrawingViewContext.Provider>
              </IoViewContext.Provider>
            </dd>
          </div>
        )}
      </dl>
      <Missing item={item} cols={empty} />
    </>
  )
}

function Value({ col, item, m, blank }: { col: ColumnDef; item: ItemDto; m: SpecModel; blank: string }) {
  const text = col.key === 'originLabel' ? m.origin(item) : cellText(col, item, m.ctx)
  if (col.fieldType === 'RICH_TEXT' && !isEmpty(rawValue(col, item))) {
    return <RichBody doc={docOf(rawValue(col, item))} text={text} label={col.label} editable={false} />
  }
  if (text === '') return blank ? <span className="specnone">{blank}</span> : null
  return wide(col) ? <span className="speclong">{text}</span> : <>{text}</>
}

/** A document's 화면 그림 on the page: the drawing its readable copy came with, its IO 항목 as the page read them. */
function SpecDrawing({ item, elements, m }: { item: ItemDto; elements: DrawingElement[] | undefined; m: SpecModel }) {
  const navigate = useNavigate()
  const children = m.spec(item.id)?.children
  const rows = useMemo(() => new Map((children ?? []).map((r) => [r.id, r])), [children])
  if (!elements) return <p className="meta">화면 그림은 화면의 그림 탭에서 봅니다.</p>
  return <StoredDrawing elements={elements} screen={item} rows={rows} open={() => navigate(`/items/${item.id}?tab=drawing`)} />
}

/** A document's IO view on the page: the 화면's IO 항목 as the page read them. */
function IoRows({ screen, m }: { screen: SpecItem | undefined; m: SpecModel }) {
  if (!screen) return <p className="meta">이 명세에 없는 화면의 IO 항목입니다.</p>
  if (!screen.children.length) return <p className="meta">{screen.item.code} IO 항목 없음</p>
  return <Children parent={screen.item} rows={screen.children} m={m} />
}

/** The children as one table with the child template's columns, its header kept in view while it scrolls. */
function Children({ parent, rows, m }: { parent: ItemDto; rows: ItemDto[]; m: SpecModel }) {
  if (!rows.length) return null
  const type = rows[0].type
  const label = m.type(type)?.label ?? type
  const cols = tableColumns(m.columns(type, parent.bizId))
  const gone = m.gone(parent.id)
  const state = gone.length > 0 || rows.some((r) => m.impact(r.id).length > 0 || m.comments(r.id) > 0 || m.since(r.id) !== undefined)
  return (
    <table className="tbl spectable" aria-label={`${parent.code} ${label}`}>
      <caption>{label} {rows.length.toLocaleString('ko-KR')}건</caption>
      <thead>
        <tr>
          {cols.map((c) => <th key={c.key} scope="col">{c.label}</th>)}
          {state && <th scope="col">상태</th>}
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => {
          const s = m.since(r.id)
          return (
            <tr key={r.id} className={s?.mark === 'ADDED' ? 'added' : undefined}>
              {cols.map((c) => {
                const changed = changedHere(c, s)
                return (
                  <td key={c.key} className={[c.key === 'code' ? 'tcode' : '', changed ? 'changed' : ''].join(' ').trim() || undefined}
                    title={changed ? `기준선: ${cellText(c, s!.before!, m.ctx) || '(빈 값)'}` : undefined}>
                    <Value col={c} item={r} m={m} blank="" />
                  </td>
                )
              })}
              {state && <td className="specstate"><State id={r.id} m={m} /><SinceMark id={r.id} m={m} /></td>}
            </tr>
          )
        })}
        {gone.map((g) => (
          <tr key={g.id} className="removed">
            {cols.map((c) => <td key={c.key} className={c.key === 'code' ? 'tcode' : undefined}>{c.key === 'code' ? g.code : c.key === 'name' ? g.name : ''}</td>)}
            <td className="specstate"><span className="pill gone">기준선 이후 삭제</span></td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

/** What uses the item, one row each: no fields, since it is built elsewhere. */
function UsedBy({ items, m }: { items: SpecItem[]; m: SpecModel }) {
  return (
    <table className="tbl spectable" aria-label="이 항목을 쓰는 것">
      <thead>
        <tr>
          <th scope="col">코드</th>
          <th scope="col">이름</th>
          <th scope="col">연결</th>
          <th scope="col">담당자</th>
          <th scope="col">상태</th>
        </tr>
      </thead>
      <tbody>
        {items.map(({ item, via }) => (
          <tr key={item.id}>
            <td><Link className="tcode" to={`/items/${item.id}/spec`}>{item.code}</Link></td>
            <td>{item.name}</td>
            <td>{via.map((v) => m.via(v)).join(', ')}</td>
            <td>{cellText(OWNER, item, m.ctx)}</td>
            <td className="specstate"><Badges item={item} m={m} /></td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}
