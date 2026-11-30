import { Suspense, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { BelongRow, SplitSpecs, useBelong } from '../ab/Belonging'
import { useVariant } from '../ab/useVariant'
import { AnalysisStrip } from '../analysis/AnalysisStrip'
import type { ItemMark } from '../analysis/api'
import { erdLink } from '../erd/erdLink'
import type { AnalysisMark, ItemDto, ItemRef } from '../api/types'
import { filesOf } from '../attachments/files'
import { BaselineCompare } from '../baseline/BaselineCompare'
import { useBaselines } from '../baseline/useBaselines'
import { useAuth } from '../auth/AuthContext'
import { useBiz } from '../biz/BizContext'
import { BizPath } from '../biz/BizTree'
import { canResume } from '../compose/draft'
import { FlowStrip } from '../flow/FlowStrip'
import { mentionText } from '../flow/ProgressLine'
import { DOC_THREAD, openOnRow } from '../grid/commentMarks'
import { originLabel } from '../grid/columns'
import { useSeenAndPinned } from '../home/useSeen'
import { keymap, matches } from '../keymap'
import type { Meta } from '../meta'
import { CopyLink } from '../CopyLink'
import { platform } from '../platform'
import { lazyChunk, StaleChunkBoundary } from '../staleChunk'
import type { ListStore } from '../sync/ListStore'
import { ErrorNote, Loading } from '../ui/State'
import { AttachmentsTab, type AttachmentsTabHandle } from './AttachmentsTab'
import { GoneItem } from './GoneItem'
import { ChildrenTab } from './ChildrenTab'
import { CommentsTab, type CommentCompose } from './CommentsTab'
import { HistoryTab } from './HistoryTab'
import { InfoTab } from './InfoTab'
import { LinksTab } from './LinksTab'
import { rememberSeen } from './seen'
import { OriginPill } from './TraceTree'
import { usePanelCells } from './usePanelCells'
import { tab as asTab, Tablist } from '../ui/Tablist'

export type DetailTab = 'info' | 'document' | 'drawing' | 'children' | 'links' | 'comments' | 'attachments' | 'history' | 'baseline'

const TAB_LABELS: Record<DetailTab, string> = {
  info: '정보', document: '문서', drawing: '그림', children: '하위 항목', links: '연결', comments: '댓글', attachments: '첨부', history: '이력',
  baseline: '기준선 비교',
}

/** Whether a ?tab= names a tab of the detail. */
export function isDetailTab(name: string | null): name is DetailTab {
  return name !== null && Object.hasOwn(TAB_LABELS, name)
}

/** Yjs and the editor's collaboration come with the first 문서 opened. */
/** The strip's mark once the list has none for the item: reviewed, nothing proposed. */
const NO_MARK: AnalysisMark = { unreviewed: false, proposals: {} }

const DocTab = lazyChunk(() => import('../doc/DocTab').then((m) => ({ default: m.DocTab })))
/** The drawing surface comes with the first 그림 opened. */
const DrawingTab = lazyChunk(() => import('../drawing/DrawingTab').then((m) => ({ default: m.DrawingTab })))

export interface DetailPanelProps {
  /** The store that holds the item: its list's own (never a second store on that list), or one for the item alone. */
  store: ListStore
  itemId: number
  meta: Meta
  projectId: number
  /** A drawer beside the list, or the whole item page. */
  mode: 'drawer' | 'page'
  /** null: the tab the item opens on, 문서 when the document is its content and 정보 otherwise. */
  tab: DetailTab | null
  onTab: (tab: DetailTab) => void
  /** Where 연결 보기 starts (a chip's item); changing `traceKey` starts it again. */
  traceRoot?: number
  traceKey?: number
  /** keymap.comment from the list: 댓글 opens with a focused composer for a thread on that cell or row. */
  comment?: CommentCompose
  /** A thread on the document's text to show on 문서 (a note of the bell). */
  thread?: number
  /** 질문 N of the 개발 명세: 댓글 shows the open threads of that field (or `_row`) alone. */
  openAt?: string
  /**
   * 열기 on a node of 연결 보기: that item's own detail; keymap.comment in 하위 항목: the child's, on 댓글 with a
   * composer for that cell (`comment`).
   */
  onOpen: (ref: ItemRef, comment?: CommentCompose) => void
  /** The drawer's 닫기 (and Esc inside it). */
  onClose?: () => void
}

/**
 * One item in detail: a header (code, name, type, 구분, status; 진행 under it for a type with a workflow, with the status
 * and its actions, and for any item while it has 영향확인 flags, with their reasons) and the tabs 정보, 문서 (types whose
 * template has a document; first for a type whose content it is), 하위 항목 (types with children), 연결, 댓글, 이력, and
 * 기준선 비교 once the project has a baseline. Each tab loads what it shows; every item edit goes through
 * `store.applyBatch`, as in the grid.
 */
export function DetailPanel({
  store, itemId, meta, projectId, mode, tab, onTab, traceRoot, traceKey, comment, thread, openAt, onOpen, onClose,
}: DetailPanelProps) {
  const snap = useSyncExternalStore(store.subscribe, store.getSnapshot)
  const { user } = useAuth()
  const { bizList } = useBiz()
  const item = snap.byId.get(itemId)
  const loaded = item !== undefined
  useEffect(() => {
    const it = loaded ? store.getSnapshot().byId.get(itemId) : undefined
    if (it) rememberSeen(it)
  }, [itemId, loaded, store])
  const typeMeta = meta.itemTypes.find((t) => t.code === (item?.type ?? store.type))
  const erd = item ? erdLink(item) : null
  const childType = meta.itemTypes.find((t) => t.parent === typeMeta?.code)
  const { columns, ctx, document: hasDocument } = usePanelCells(meta, projectId, item, snap.links, snap.templateVersion)
  const baselines = useBaselines(projectId)
  const tabs: DetailTab[] = childType
    ? ['info', 'children', 'links', 'comments', 'attachments', 'history']
    : ['info', 'links', 'comments', 'attachments', 'history']
  const documentBody = typeMeta?.body === 'DOCUMENT'
  // Such a type's template always has the document, so the tab need not wait for the template to open on it.
  if (documentBody) tabs.unshift('document')
  else if (hasDocument) tabs.splice(1, 0, 'document')
  // A 화면 is drawn on its item page, where there is room: its IO 항목 are the drawing's inputs.
  if (mode === 'page' && hasDocument && childType?.code === 'SCREEN_IO') tabs.splice(tabs.indexOf('document') + 1, 0, 'drawing')
  if (baselines?.length) tabs.push('baseline')
  const openComments = openOnRow(snap.commentCounts, itemId)
  const openOnText = snap.commentCounts.get(itemId)?.[DOC_THREAD] ?? 0
  const files = snap.attachmentCounts.get(itemId) ?? 0
  const flagged = (snap.impactCounts.get(itemId) ?? 0) > 0
  // 현행 분석: the strip under the header, and 정보's AI marks on the fields the import still holds, while not reviewed.
  const aiMark = snap.analysis.get(itemId)
  const [aiFields, setAiFields] = useState<{ itemId: number; fields: ReadonlySet<string> } | null>(null)
  const onAiMark = useCallback((m: ItemMark | null) => {
    setAiFields(m?.unreviewed ? { itemId, fields: new Set(m.fields) } : null)
  }, [itemId])
  // A review takes the item's mark off the list, and the strip stays for the item to say who reviewed it and when.
  const [aiShown, setAiShown] = useState<number | null>(null)
  if (aiMark && aiShown !== itemId) setAiShown(itemId)
  const current = tab && tabs.includes(tab) ? tab : tabs[0]
  const reqLinks = snap.links.filter((l) => l.type === 'REQ_ITEM' && l.to.id === itemId).length
  // The REFINES links of the item decide who a 확인요청 asks, and its REQ_ITEM links what 구현 진행 counts, so 진행
  // loads again when they change.
  const refines = snap.links.filter((l) => (l.type === 'REFINES' && (l.from.id === itemId || l.to.id === itemId))
    || (l.type === 'REQ_ITEM' && l.from.id === itemId)).map((l) => l.id).sort().join(',')

  const [pinned, togglePin] = useSeenAndPinned(itemId, mode === 'drawer')
  // B: a 요청 or 명세 shows its 소속, a 명세 its alias beside its code, a 요청 the 명세 it was split into.
  const b = useVariant() === 'B'
  const owned = b && (item?.type === 'BIZ_REQ' || item?.type === 'BA_REQ')
  const belong = useBelong(projectId, item, owned, refines)

  // A person of the 진행 줄: 댓글 of this item, with them @-named. The newer of this and the caller's composer opens.
  const [asked, setAsked] = useState<{ itemId: number; compose: CommentCompose } | null>(null)
  const mine = asked?.itemId === itemId ? asked.compose : undefined
  const compose = mine && (!comment || mine.key > comment.key) ? mine : comment
  const mention = (p: { id: number; name: string }) => {
    setAsked({ itemId, compose: { field: null, key: Date.now(), initial: mentionText(p) } })
    onTab('comments')
  }

  // 첨부: a paste anywhere in the panel attaches (a click leaves the focus on the tab button, or on the panel itself
  // where buttons take none), except one into a text field. The tab handles pastes inside it itself.
  const attach = useRef<AttachmentsTabHandle>(null)
  const onPaste = (e: React.ClipboardEvent) => {
    if (current !== 'attachments' || e.defaultPrevented || typesText(e.target)) return
    const files = filesOf(e.clipboardData)
    if (!files.length) return
    e.preventDefault()
    attach.current?.add(files)
  }

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!onClose || e.defaultPrevented || !matches(e.nativeEvent, keymap.closePanel)) return
    if ((e.target as Element).closest?.('.grid')) return // the nested grid's own Esc
    e.preventDefault()
    onClose()
  }

  // An item the store does not have (in the 휴지통, or gone): its name from the server, and the ways back instead of tabs.
  const [goneItem, setGoneItem] = useState<ItemDto | null>(null)
  const gone = snap.loaded && !item
  const Heading = mode === 'page' ? 'h2' : 'h3'

  // A workflow type's 상태 is above, among its steps (FlowStrip), and moves only by its buttons: not a field here too.
  const infoColumns = useMemo(
    () => (columns && typeMeta?.workflow ? columns.filter((c) => c.key !== 'status') : columns),
    [columns, typeMeta?.workflow],
  )
  const body = () => {
    if (!snap.loaded) return <Loading />
    if (!item) return <ErrorNote>{snap.error ?? '삭제되었거나 없는 항목입니다.'}</ErrorNote>
    switch (current) {
      case 'info':
        return infoColumns && ctx
          ? <InfoTab item={item} columns={infoColumns} ctx={ctx} pending={snap.pending} rejected={snap.rejected} me={user ?? null}
              onEdit={(edit) => store.applyBatch({ edits: [edit] })} ai={aiMark && aiFields?.itemId === itemId ? aiFields.fields : undefined}
              signOff={typeMeta?.signOff} />
          : <Loading />
      case 'document':
        return (
          <StaleChunkBoundary>
            <Suspense fallback={<p className="meta">문서를 여는 중…</p>}>
              <DocTab key={item.id} item={item} me={user ?? null} meta={meta} projectId={projectId} bizList={bizList} watch={store.watchComments}
                focus={thread ?? null} />
            </Suspense>
          </StaleChunkBoundary>
        )
      case 'drawing':
        return (
          <StaleChunkBoundary>
            <Suspense fallback={<p className="meta">그림을 여는 중…</p>}>
              <DrawingTab key={item.id} item={item} me={user ?? null} meta={meta} projectId={projectId} bizList={bizList} />
            </Suspense>
          </StaleChunkBoundary>
        )
      case 'children':
        return childType ? <ChildrenTab key={item.id} parent={item} childType={childType} meta={meta} projectId={projectId}
          onComment={(child, field) => onOpen(child, { field, key: Date.now() })} /> : null
      case 'links':
        return <LinksTab key={`${item.id}:${traceRoot ?? ''}:${traceKey ?? 0}`} item={item} links={snap.links} meta={meta} projectId={projectId}
          me={user ?? null} bizList={bizList} traceRoot={traceRoot} onOpen={onOpen} />
      case 'comments':
        return <CommentsTab key={item.id} item={item} columns={columns} watch={store.watchComments} projectId={projectId}
          me={user ?? null} compose={compose} openAt={openAt} />
      case 'attachments':
        return <AttachmentsTab key={item.id} ref={attach} item={item} projectId={projectId} watch={store.watchAttachments}
          me={user ?? null} />
      case 'history':
        return columns && ctx
          ? <HistoryTab key={item.id} item={item} columns={columns} ctx={ctx} meta={meta} me={user ?? null} watch={store.watchAttachments} projectId={projectId} />
          : <Loading />
      case 'baseline':
        return baselines?.length
          ? <BaselineCompare key={item.id} itemId={item.id} projectId={projectId} meta={meta} baselines={baselines} />
          : null
    }
  }

  const Root = mode === 'drawer' ? 'aside' : 'section'
  if (gone) {
    return (
      <Root className={`detail ${mode}`} aria-label="항목 상세" tabIndex={-1} onKeyDown={onKeyDown}>
        <header className="dhead">
          <div className="dtitle">
            <Heading>
              <span className="tcode">{goneItem?.code ?? ''}</span>
              {goneItem?.name && <span className="dname">{goneItem.name}</span>}
            </Heading>
          </div>
          {onClose && <div className="dacts"><button type="button" className="btn sm" onClick={onClose}>닫기</button></div>}
        </header>
        <div className="dbody">
          <GoneItem key={itemId} store={store} itemId={itemId} projectId={projectId} typeLabel={typeMeta?.label ?? '항목'} signOff={typeMeta?.signOff}
            me={user ?? null} onFound={setGoneItem} />
        </div>
      </Root>
    )
  }
  return (
    <Root className={`detail ${mode}`} aria-label="항목 상세" tabIndex={-1} onKeyDown={onKeyDown} onPaste={onPaste}>
      <header className="dhead">
        <div className="dtitle">
          <BizPath bizId={item?.bizId} />
          <Heading>
            <span className="tcode">{item?.code ?? ''}</span>
            {belong?.alias && <span className="talias" title="소속 번호">{belong.alias}</span>}
            {item?.name && <span className="dname">{item.name}</span>}
          </Heading>
          <div className="dmeta">
            <span className="meta">{typeMeta?.label ?? ''}</span>
            {item && typeMeta && <OriginPill label={originLabel(typeMeta.kind, item.origin, reqLinks)} />}
            {belong?.kind && <OriginPill label={belong.kind} />}
            {item?.status && !typeMeta?.workflow && <span className="tstatus">{item.status}</span>}
          </div>
        </div>
        <div className="dacts">
          <button type="button" className="btn ghost sm pinbtn" aria-pressed={pinned === true} disabled={pinned === null} onClick={togglePin}
            title="고정한 항목은 내 할 일과 빈 검색창 맨 위에 보입니다">고정</button>
          {item && canResume(user, item) && <Link className="btn ghost sm" to={`/write/${itemId}`} title="요구사항 쓰기에서 이어서 씁니다">작성 계속</Link>}
          <Link className="btn ghost sm" to={`/items/${itemId}/spec`} title="개발 명세">{b ? '개발 명세' : '명세'}</Link>
          <CopyLink className="btn ghost sm" what="이 항목" path={() => `/items/${itemId}${current === tabs[0] ? '' : `?tab=${current}`}`} />
          {erd && <Link className="btn ghost sm" to={erd} title="ERD에서 이 항목의 상자를 가운데 둡니다">ERD에서 보기</Link>}
          {mode === 'drawer' && (
            <>
              <Link className="btn ghost sm" to={`/items/${itemId}`} title="이 항목을 페이지로 엽니다. Ctrl을 누른 채 누르면 새 탭으로 엽니다.">크게 보기</Link>
              <button type="button" className="btn ghost sm iconbtn" title="새 탭으로 열기" aria-label="새 탭으로 열기"
                onClick={() => platform.openWindow(`/items/${itemId}`)}>
                <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
                  <path fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"
                    d="M9.5 2.5h4v4M13.5 2.5 7.5 8.5M11.5 9.5v3a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1h3" />
                </svg>
              </button>
            </>
          )}
          {onClose && <button type="button" className="btn sm" onClick={onClose}>닫기</button>}
        </div>
      </header>
      {item && owned && (
        <BelongRow projectId={projectId} item={item} belong={belong} me={user ?? null}
          onEdit={(field, value) => store.applyBatch({ edits: [{ itemId: item.id, field, value }] })} />
      )}
      {item && (typeMeta?.workflow || flagged) && (
        <FlowStrip key={item.id} item={item} workflow={!!typeMeta?.workflow} statuses={typeMeta?.defaultStatuses} watch={store.watchFlow} again={refines}
          onMention={mention} />
      )}
      {item && b && item.type === 'BIZ_REQ' && <SplitSpecs projectId={projectId} requestId={item.id} again={refines} />}
      {item && (aiMark || aiShown === item.id) && (
        <AnalysisStrip key={item.id} projectId={projectId} itemId={item.id} mark={aiMark ?? NO_MARK} again={item} columns={columns} onMark={onAiMark} />
      )}
      <Tablist label="상세 탭">
        {tabs.map((t) => (
          <button key={t} type="button" {...asTab(t === current)} id={`dtab-${t}`} aria-controls="dtab-panel"
            className={t === current ? 'on' : undefined} onClick={() => onTab(t)}>
            {TAB_LABELS[t]}{t === 'comments' && openComments > 0 && <span className="tcount"> {openComments}</span>}
            {t === 'document' && openOnText > 0 && <span className="tcount"> {openOnText}</span>}
            {t === 'attachments' && files > 0 && <span className="tcount"> {files}</span>}
          </button>
        ))}
      </Tablist>
      <div className="dbody" role="tabpanel" id="dtab-panel" aria-labelledby={`dtab-${current}`}>
        {body()}
      </div>
    </Root>
  )
}

/** Whether a paste there goes into text (a text field or an editable element): then it is not an attachment. */
function typesText(target: EventTarget): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true
  return target instanceof HTMLInputElement && !['checkbox', 'radio', 'button', 'submit', 'reset', 'file', 'range', 'color'].includes(target.type)
}
