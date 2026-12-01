import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref } from 'react'
import type { ItemDto } from '../api/types'
import { ROW_H, rowFitHeight, textMeasure } from './rowFit'
import { attachmentApi } from '../attachments/api'
import { LeaveDoneDialog, leavesDone } from '../flow/LeaveDoneDialog'
import { isImeKey, keymap, matches } from '../keymap'
import type { ListRights } from '../permissions'
import { platform } from '../platform'
import { ConfirmDialog } from '../ui/Dialog'
import { projectText, richValue, type RichNode } from '../richtext/value'
import type { CellEdit, CellError, CellKey } from '../sync/ListStore'
import type { Notify } from '../sync/SyncContext'
import { GridActions, whyReadOnly, type GridList, type GridStore } from './actions'
import { anchorSel, followIds, gridIndex, rowIndexOf, sameAnchor, toSel, type SelAnchor } from './anchor'
import { withAnalysis, withAttachments, withComments, withImpact, type AnalysisMarks, type AttachmentCounts, type CellContext, type ImpactCounts } from './cells'
import { commentTarget, type CommentCounts } from './commentMarks'
import { choicesFor, ChoiceList, currentChoices, editorKind, filterChoices, initialText, isChoiceKind, toEdit, type ChoiceAdd, type EditorKind } from './CellEditor'
import { ROW_NUM, type ColumnDef } from './columns'
import { FillHandle, type Box } from './FillHandle'
import { useFind } from './FindBar'
import { LostEdit, useLostEdit } from './LostEdit'
import { GroupRow, Row, SubLine } from './GridRow'
import { headerRect, HeaderRow, type HeaderControls } from './HeaderRow'
import { displayRows, rowNumWidth, scrollLeftFor, useGridLayout, type SubRow } from './layout'
import { attachPastedImage, pastedImage } from './pasteImage'
import type { CreatedRow } from './pins'
import { PresenceLayer, type PresenceMark } from './PresenceLayer'
import { RichCellDialog } from './RichCellDialog'
import { move, moveTo, range, selectAll, single, type Bounds, type Cell, type Range, type Sel } from './selection'
import { useRowDrag } from './useRowDrag'
import type { GroupHeader } from './viewModel'
import './grid.css'

/** 줄 높이: every row of a list has the same height, one line or up to three. */
const HEADER_HEIGHT = 32
const NO_GROUPS: readonly GroupHeader[] = []
const NO_SUBS: readonly SubRow[] = []
const LONG_TEXT_HEIGHT = 120

export interface GridProps {
  /** From buildColumns; a leading `rowNum` column becomes the frozen row header and is not selectable. */
  columns: ColumnDef[]
  /** Item rows in display order: what selection, keys, copy, paste, fill and find work on. */
  rows: ItemDto[]
  /** A grouped view's headers, each above item row `at`; they are drawn, never selected. */
  groups?: readonly GroupHeader[]
  /** Read-only lines under rows (a 화면's 명세 and 요청), in order of `at`; drawn, never selected. */
  subRows?: readonly SubRow[]
  /** A sub row's code clicked: opens that item. */
  onOpenSub?: (id: number, type: string) => void
  pending: ReadonlyMap<CellKey, unknown>
  rejected: ReadonlyMap<CellKey, CellError>
  ctx: CellContext
  /** The list's store, the only way out: every action is one applyBatch and one undo group. */
  store: GridStore
  /** The list, for the rows the grid creates. */
  list: GridList
  /**
   * What the user may change and add (permissions.ts): other cells look read-only, open no editor and are left out of
   * paste, fill and clear; no rows are added where they may not be. Without it, everything. The server checks again.
   */
  rights?: ListRights
  /** The view is sorted or grouped: rows have no position to drag to, so row-number drag is off. */
  sorted?: boolean
  /** Short messages: cells undo left alone, a paste too large, what 모두 바꾸기 changed. */
  notify?: Notify
  /** 행 높이: 1 line (32px), or 'fit': each row as tall as its longest cell, up to rowFit.FIT_LINES lines. */
  rowLines?: 1 | 'fit'
  /** Sort, filter, resize, reorder and the column menu; without it the header is plain. */
  header?: HeaderControls
  /** Rows this grid created (행 추가, a paste past the end), for the list to pin under its view (see pins.ts). */
  onCreated?: (rows: CreatedRow[]) => void
  /** Data columns frozen after the row header. */
  frozen?: number
  /** The active cell (null: no rows) and whether the grid has the keyboard, on every change of either. */
  onCursor?: (cell: GridCursor | null, focused: boolean) => void
  /** How many rows are picked, several or one whole by its number (0: none), on every change. */
  onRowsPicked?: (count: number) => void
  /** keymap.openDetail / openDetailWindow on the active row. */
  onOpenDetail?: (itemId: number, inWindow: boolean) => void
  /** The code opens the row's 상세 (a link: a click opens it here, Ctrl+click in a new tab): a 현업's list, where they read. */
  codeLinks?: boolean
  /**
   * Open comment threads (ListSnapshot.commentCounts; ctx's own when not given). Kept apart from ctx: new counts redraw
   * only the rows whose counts changed, and ctx (with its link index) stays as it was.
   */
  commentCounts?: CommentCounts
  /** The items' attachments (ListSnapshot.attachmentCounts; ctx's own when not given), kept apart like `commentCounts`. */
  attachmentCounts?: AttachmentCounts
  /** Open 영향확인 flags (ListSnapshot.impactCounts; ctx's own when not given), kept apart like `commentCounts`. */
  impactCounts?: ImpactCounts
  /** 현행 분석 marks (ListSnapshot.analysis; ctx's own when not given), kept apart like `commentCounts`. */
  analysis?: AnalysisMarks
  /** keymap.comment: a new thread on the active cell (`field`), or on the row (null: the row number, a derived column). */
  onComment?: (itemId: number, field: string | null) => void
  /** Where the others viewing the list are. */
  presence?: readonly PresenceMark[]
  /** A choice typed that the cell's list lacks: how to add it here (an option, an 업무), or null where it cannot be added. */
  addChoice?: (col: ColumnDef, item: ItemDto, text: string) => ChoiceAdd | null
  label?: string
  ref?: Ref<GridHandle>
}

/** The active cell, by item id and column key. */
export interface GridCursor {
  id: number
  key: string
}

const NO_MARKS: readonly PresenceMark[] = []

/** For the page's toolbar. */
export interface GridHandle {
  /** 행 추가: a row after the active one, which then becomes active. */
  insertRow(): void
  /** Gives the grid the keyboard again (after a menu or dialog). */
  focus(): void
  /** Makes a row's cell active and scrolls to it (key null: the row's first cell); nothing when the row is not shown. */
  goTo(itemId: number, key: string | null): void
  /** The active cell and how far the grid is scrolled; null before it has a cell. */
  spot(): GridSpot | null
  /** Back to a spot: its cell active again where its row still shows, and the same scroll. */
  restore(spot: GridSpot): void
  /** The ids of the selected rows (the active row's alone without a selection), saved rows only. */
  selectedIds(): number[]
}

/** Where a grid was: what the list keeps to come back to (pages/openDetail.ts). */
export interface GridSpot {
  id: number
  key: string
  top: number
  left: number
}

interface Editing {
  itemId: number
  key: string
  kind: EditorKind
  /** 'enter': started by typing, arrows commit and move; 'edit': F2/Enter/double-click, arrows move the caret. */
  mode: 'enter' | 'edit'
  initial: string
  filter: string
  hi: number
  checked: string[]
}

const ARROWS: Record<string, [number, number]> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }

/**
 * The spreadsheet surface: rows and columns virtualized, the row header and the first `frozen` columns sticky.
 * One hidden textarea (the sink) holds focus while the grid is active. Typing a key or starting an IME composition
 * turns it into the visible editor over the active cell without clearing it, so the composition goes on inside it
 * and the first syllable is kept.
 */
export function Grid({
  columns: given, rows, groups = NO_GROUPS, subRows = NO_SUBS, onOpenSub, pending, rejected, ctx, store, list, rights, sorted = false, notify, rowLines = 1, header, onCreated, frozen = 2,
  onCursor, onRowsPicked, onOpenDetail, codeLinks = false, onComment, presence = NO_MARKS, label, ref, commentCounts, attachmentCounts, impactCounts, analysis, addChoice,
}: GridProps) {
  const counts = commentCounts ?? ctx.commentCounts
  const files = attachmentCounts ?? ctx.attachmentCounts
  const flags = impactCounts ?? ctx.impactCounts
  const marks = analysis ?? ctx.analysis
  /** ctx with the counts, for what reads every cell's text (copy, find); rows get ctx and their own counts. */
  const cells = useMemo(() => withAnalysis(withImpact(withAttachments(withComments(ctx, counts), files), flags), marks), [ctx, counts, files, flags, marks])
  // The row number as wide as its number and badges need (layout.ts).
  const rowNum = useMemo(() => rowNumWidth(rows, counts, flags, marks), [rows, counts, flags, marks])
  const columns = useMemo(
    () => (given[0]?.key === ROW_NUM && given[0].width < rowNum ? [{ ...given[0], width: rowNum }, ...given.slice(1)] : given),
    [given, rowNum],
  )
  const scrollRef = useRef<HTMLDivElement>(null)
  const sinkRef = useRef<HTMLTextAreaElement>(null)
  const disp = useMemo(() => displayRows(rows.length, groups, subRows), [rows.length, groups, subRows])
  // 행 높이 맞춤: each item row's height from its cells' text in the grid's font, every column counted, drawn or not;
  // group headers and sub rows keep one line. A row is worked out again only when it, the columns or ctx change.
  const fit = rowLines === 'fit'
  const [font, setFont] = useState<string | null>(null)
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!fit || !el) return
    const cs = getComputedStyle(el)
    setFont(`${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`)
  }, [fit])
  const measure = useMemo(() => (fit ? textMeasure(font ?? '13px sans-serif') : null), [fit, font])
  const fitted = useMemo(() => new WeakMap<ItemDto, number>(), [measure, columns, ctx])
  const heights = useMemo(() => {
    if (!measure) return null
    const size: number[] = new Array(disp.count)
    const tops: number[] = new Array(disp.count + 1)
    tops[0] = 0
    for (let d = 0; d < disp.count; d++) {
      const at = disp.at(d)
      let h = ROW_H
      if (at >= 0) {
        const item = rows[at]
        h = fitted.get(item) ?? rowFitHeight(item, columns, ctx, measure)
        fitted.set(item, h)
      }
      size[d] = h
      tops[d + 1] = tops[d] + h
    }
    return { size, tops }
  }, [measure, fitted, disp, rows, columns, ctx])
  const sizeOf = (d: number) => (heights ? heights.size[d] ?? ROW_H : ROW_H)
  const topOf = (d: number) => (heights ? heights.tops[Math.min(d, disp.count)] : d * ROW_H)
  const { lead, dataCols, offsets, totalWidth, contentWidth, frozenCount, frozenWidth, rowV, colV } = useGridLayout(scrollRef, columns, disp.count, sizeOf, heights, frozen)
  const bounds: Bounds = { rows: rows.length, cols: dataCols.length }

  // The selection is held by item id and column key: in a live list rows move under the user (others insert and
  // delete; a template push inserts a field), and every move starts from where the anchored item is now.
  const ix = useMemo(() => gridIndex(rows.map((r) => r.id), dataCols.map((c) => c.key)), [rows, dataCols])
  const [pos, setPosState] = useState<SelAnchor>(() => anchorSel(single(0, 0), ix))
  const [editing, setEditingState] = useState<Editing | null>(null)
  /**
   * A rich text cell open in its dialog: the row and column as they were when it opened, and (opened by typing) what was
   * typed, which the dialog reads once its body has the focus. The sink keeps it until the dialog closes: an editor the
   * body makes again while it loads (a first, cold load) reads it too.
   */
  const [rich, setRichState] = useState<{ item: ItemDto; col: ColumnDef; typed?: () => string } | null>(null)
  /** A 산출물's 상태 cell moved out of 작성완료: the edit waits for its reason (LeaveDoneDialog). */
  const [leaving, setLeaving] = useState<{ edit: CellEdit; done: string } | null>(null)
  /** Several rows on their way to the 휴지통 (Mod+-): the question, and who waits for its answer. */
  const [trashing, setTrashing] = useState<{ rows: number; answer: (yes: boolean) => void } | null>(null)
  const richRef = useRef(rich)
  const setRich = useCallback((r: typeof rich) => {
    richRef.current = r
    setRichState(r)
  }, [])
  const posRef = useRef(pos)
  const editRef = useRef(editing)
  const setPos = useCallback((p: SelAnchor) => {
    posRef.current = p
    setPosState(p)
  }, [])
  const setEditing = useCallback((e: Editing | null) => {
    editRef.current = e
    setEditingState(e)
  }, [])
  /** The edit whose row someone else deleted, its text kept; input meant for it goes nowhere (LostEdit.tsx). */
  const [lost, lostEdit] = useLostEdit()
  const geom = { disp, sizeOf, topOf }
  const latest = useRef({ rows, dataCols, ix, ctx: cells, store, list, rights, sorted, notify, onCreated, bounds, geom, onOpenDetail, onComment, addChoice })
  latest.current = { rows, dataCols, ix, ctx: cells, store, list, rights, sorted, notify, onCreated, bounds, geom, onOpenDetail, onComment, addChoice }
  /** A cell that takes an editor: not a read-only column, and one the user may change. */
  const editable = (item: ItemDto, col: ColumnDef) => !col.readOnly && (latest.current.rights?.cell(item, col.key) ?? true)
  const realIdOf = (id: number) => latest.current.store.realIdOf(id)
  /** The selection in the rows last rendered. */
  const getSel = (): Sel => toSel(posRef.current, latest.current.ix)
  const setSel = useCallback((s: Sel) => setPos(anchorSel(s, latest.current.ix)), [setPos])
  // Re-anchor once rows or columns change: a created row is followed from its temp id to its real one; a deleted item
  // gives way to the row now in its place. An open editor follows its row the same way, so the typed text is kept; when
  // its row was deleted, the edit ends unsent and the text is shown to copy (LostEdit), never written to another row.
  useLayoutEffect(() => {
    const resolve = (id: number) => latest.current.store.realIdOf(id)
    const next = anchorSel(toSel(followIds(posRef.current, ix, resolve), ix), ix)
    if (!sameAnchor(next, posRef.current)) setPos(next)
    const ed = editRef.current
    if (ed && !ix.rowOf.has(ed.itemId)) {
      const real = resolve(ed.itemId)
      if (real !== null && ix.rowOf.has(real)) {
        setEditing({ ...ed, itemId: real })
      } else {
        const text = isChoiceKind(ed.kind) ? (ed.kind === 'multi' ? ed.checked.join(', ') : ed.filter) : sinkRef.current?.value ?? ''
        setEditing(null)
        clearSink()
        lostEdit.keep(text)
      }
    }
  }, [ix, setPos, setEditing, lostEdit])

  // Where the cursor is, for presence and for the list to keep the active row where it is (pins.ts).
  const [focused, setFocused] = useState(false)
  const cursorId = pos.focus.id
  const cursorKey = pos.focus.key
  const onCursorRef = useRef(onCursor)
  onCursorRef.current = onCursor
  useEffect(() => {
    onCursorRef.current?.(cursorId !== null && cursorKey !== null ? { id: cursorId, key: cursorKey } : null, focused)
  }, [cursorId, cursorKey, focused])

  // Rows picked, several or one whole by its number, for the list's bar of what to do with them (0: none).
  const pickedRange = range(toSel(pos, ix))
  const picked = ix.rowIds.length === 0 ? 0
    : pickedRange.r2 > pickedRange.r1 || (pickedRange.c1 === 0 && pickedRange.c2 === bounds.cols - 1 && bounds.cols > 1) ? pickedRange.r2 - pickedRange.r1 + 1 : 0
  const onRowsPickedRef = useRef(onRowsPicked)
  onRowsPickedRef.current = onRowsPicked
  useEffect(() => {
    onRowsPickedRef.current?.(picked)
  }, [picked])

  // The first paint that shows rows (Task 18 measures navigation → this mark).
  const marked = useRef(false)
  useEffect(() => {
    if (marked.current || rows.length === 0) return
    marked.current = true
    requestAnimationFrame(() => setTimeout(() => performance.mark('list:first-render'), 0))
  }, [rows.length])

  // ---- focus, scrolling, moving

  const focusSink = () => sinkRef.current?.focus({ preventScroll: true })
  // The grid is active once it opens, unless a menu (보기, 파일) was opened while the list loaded: the focus stays in it.
  useEffect(() => {
    if (document.activeElement?.closest('.popup')) return
    sinkRef.current?.focus({ preventScroll: true })
  }, [])

  const ensureVisible = (cell: Cell) => {
    const el = scrollRef.current
    if (!el) return
    const g = latest.current.geom
    const d = g.disp.displayOf(cell.r)
    const top = g.topOf(d)
    const rh = g.sizeOf(d)
    const viewH = el.clientHeight - HEADER_HEIGHT
    if (top < el.scrollTop) el.scrollTop = top
    else if (top + rh > el.scrollTop + viewH) el.scrollTop = top + rh - viewH
    const left = scrollLeftFor(offsets, frozenCount, cell.c + lead, el.scrollLeft, el.clientWidth)
    if (left !== null) el.scrollLeft = left
  }

  const select = (s: Sel) => {
    setSel(s)
    ensureVisible(s.focus)
  }

  const moveBy = (dr: number, dc: number, extend = false) => select(move(getSel(), dr, dc, extend, latest.current.bounds))

  // ---- actions: clipboard, fill, clear, rows, undo (see actions.ts)

  const ensureVisibleRef = useRef(ensureVisible)
  ensureVisibleRef.current = ensureVisible
  /** The row an action put the cursor on (a created row, by temp id): scrolled to by id once the rows show it. */
  const reveal = useRef<number | null>(null)
  const actions = useMemo(() => new GridActions({
    store,
    list: () => latest.current.list,
    view: () => ({
      rows: latest.current.rows, cols: latest.current.dataCols, ctx: latest.current.ctx, sel: getSel(), sorted: latest.current.sorted,
      rights: latest.current.rights,
    }),
    notify: (text, action) => (action ? latest.current.notify?.(text, action) : latest.current.notify?.(text)),
    setAnchor: (s) => {
      setPos(s)
      ensureVisibleRef.current({ r: s.focus.r, c: s.focus.c })
      const id = s.focus.id
      reveal.current = id !== null && !latest.current.ix.rowOf.has(id) ? id : null // not drawn yet: once it is
    },
    created: (rows) => latest.current.onCreated?.(rows),
    confirmDelete: (rows) => new Promise((answer) => setTrashing({ rows, answer })),
  }), [store]) // getSel, setPos and ensureVisible go through refs
  useEffect(() => actions.attach(), [actions])
  useLayoutEffect(() => {
    if (reveal.current === null) return
    const r = rowIndexOf(reveal.current, ix, (id) => latest.current.store.realIdOf(id))
    if (r === undefined) return
    reveal.current = null
    ensureVisibleRef.current({ r, c: getSel().focus.c })
  }, [ix])

  // 찾기·바꾸기 (see FindBar.tsx): the bar above the grid, its found cells highlighted.
  const find = useFind({
    rows, cols: dataCols, ctx: cells, ix,
    sel: getSel,
    go: (c) => select(single(c.r, c.c)),
    replace: (edits) => actions.replace(edits),
    focusGrid: () => focusSink(),
  })

  /** keymap.columnMenu: the active column's menu, under its header. */
  const openColumnMenu = () => {
    const ci = getSel().focus.c + lead
    const el = scrollRef.current
    if (el && header && columns[ci]) header.onMenu(columns[ci].key, headerRect(el, offsets, frozenCount, ci, HEADER_HEIGHT))
  }

  // ---- editing

  const clearSink = () => {
    const sink = sinkRef.current
    if (!sink) return
    sink.value = ''
    sink.style.height = ''
  }

  const sinkText = () => sinkRef.current?.value ?? ''

  const beginEdit = (mode: Editing['mode'], fromSink: boolean): boolean => {
    const { rows: rs, dataCols: cols, ctx: cx } = latest.current
    const f = getSel().focus
    const item = rs[f.r]
    const col = cols[f.c]
    const sink = sinkRef.current
    if (!item || !col || !sink) return false
    if (!editable(item, col)) {
      const why = fromSink ? whyReadOnly(col) ?? latest.current.rights?.why?.(item) ?? null : null
      if (why) latest.current.notify?.(why)
      return false
    }
    const kind = editorKind(col)
    if (kind === 'rich') { // a body is not a line of text: what is typed (and typed on while it opens) goes to the dialog
      if (!fromSink) clearSink()
      setSel(single(f.r, f.c))
      setRich({ item, col, typed: fromSink ? sinkText : undefined })
      return true
    }
    const initial = initialText(col, item, cx)
    if (!fromSink) sink.value = isChoiceKind(kind) ? '' : initial
    const filter = isChoiceKind(kind) ? sink.value : ''
    const current = currentChoices(col, item, cx)
    const shown = filterChoices(choicesFor(col, cx), filter)
    setSel(single(f.r, f.c))
    setEditing({ itemId: item.id, key: col.key, kind, mode, initial, filter, hi: filter ? 0 : Math.max(0, shown.indexOf(current[0])), checked: current })
    if (!fromSink) sink.setSelectionRange(sink.value.length, sink.value.length)
    grow()
    return true
  }

  const grow = () => {
    const sink = sinkRef.current
    if (!sink || !editRef.current || isChoiceKind(editRef.current.kind)) return
    sink.style.height = ''
    if (sink.scrollHeight > sink.clientHeight) sink.style.height = `${Math.min(sink.scrollHeight + 4, 320)}px`
  }

  const endEdit = () => {
    setEditing(null)
    clearSink()
  }

  /** Ends the edit and sends what changed; `picked` overrides the highlighted choice (a click). */
  const commit = (picked?: string) => {
    const ed = editRef.current
    if (!ed) return
    const { rows: rs, dataCols: cols, ctx: cx } = latest.current
    const idx = rowIndexOf(ed.itemId, latest.current.ix, realIdOf) // the row may have been acked meanwhile
    const item = idx === undefined ? undefined : rs[idx]
    const col = cols.find((c) => c.key === ed.key)
    let edit: CellEdit | null = null
    if (item && col && editable(item, col)) {
      if (!isChoiceKind(ed.kind)) {
        edit = toEdit(col, item, cx, { text: sinkRef.current?.value ?? '', initial: ed.initial })
      } else if (ed.kind === 'multi') {
        edit = toEdit(col, item, cx, { picked: ed.checked })
      } else {
        const choice = picked ?? filterChoices(choicesFor(col, cx), ed.filter)[ed.hi]
        if (choice !== undefined) edit = toEdit(col, item, cx, { picked: [choice] })
      }
    }
    endEdit()
    if (edit && col?.done && leavesDone(col.done, item?.status, edit.value)) setLeaving({ edit, done: col.done })
    else if (edit) actions.commit([edit])
  }

  /** The reason given: the status goes with it, and the server posts it as the row's comment. */
  const leaveDone = (reason: string) => {
    if (leaving) actions.commit([{ ...leaving.edit, reason }])
    return Promise.resolve(null)
  }

  /** The dialog's body as one edit of the row it opened on, wherever that row is now; a deleted row's text is kept to copy. */
  const saveRich = (doc: RichNode) => {
    const r = rich
    setRich(null)
    clearSink()
    if (!r) return
    const idx = rowIndexOf(r.item.id, latest.current.ix, realIdOf)
    const item = idx === undefined ? undefined : latest.current.rows[idx]
    if (item && editable(item, r.col)) actions.commit([{ itemId: item.id, field: r.col.key, value: richValue(doc) }])
    else lostEdit.keep(projectText(doc))
    focusSink()
  }

  const closeRich = () => {
    setRich(null)
    clearSink()
    focusSink()
  }

  const richUpload = (item: ItemDto) => {
    const id = item.id > 0 ? item.id : realIdOf(item.id)
    return id === null ? undefined : (file: File) => attachmentApi.toItem(id, file).then((a) => a.id)
  }

  const toggle = (choice: string | undefined) => {
    const ed = editRef.current
    if (!ed || choice === undefined) return
    const checked = ed.checked.includes(choice) ? ed.checked.filter((c) => c !== choice) : [...ed.checked, choice]
    setEditing({ ...ed, checked })
  }

  const shownChoices = (ed: Editing): string[] => {
    const col = latest.current.dataCols.find((c) => c.key === ed.key)
    return col ? filterChoices(choicesFor(col, latest.current.ctx), ed.filter) : []
  }

  /** The line that adds what was typed, when the list lacks it exactly and the page may add it to this cell. */
  const addFor = (ed: Editing, shown: string[]): ChoiceAdd | null => {
    const text = ed.filter.trim()
    const make = latest.current.addChoice
    if (!text || !make || shown.some((c) => c.trim().toLowerCase() === text.toLowerCase())) return null
    const col = latest.current.dataCols.find((c) => c.key === ed.key)
    const idx = rowIndexOf(ed.itemId, latest.current.ix, realIdOf)
    const item = idx === undefined ? undefined : latest.current.rows[idx]
    return col && item && editable(item, col) ? make(col, item, text) : null
  }

  /** Adds the typed choice, then sets it: a multi cell keeps what was checked besides. */
  const addPicked = (ed: Editing, add: ChoiceAdd) => {
    endEdit()
    void add.run().then((r) => {
      if (!r) return
      const value = ed.kind === 'multi' ? [...ed.checked, r.choice] : r.value
      actions.commit([{ itemId: ed.itemId, field: ed.key, value, local: ed.kind === 'multi' ? value : r.local }])
    })
  }

  // ---- keyboard

  const onEditKey = (e: React.KeyboardEvent<HTMLTextAreaElement>, ed: Editing) => {
    const plain = !e.altKey && !e.ctrlKey && !e.metaKey
    if (e.key === 'Escape') {
      e.preventDefault()
      endEdit()
      return
    }
    if (e.key === 'Tab') {
      e.preventDefault()
      commit()
      moveBy(0, e.shiftKey ? -1 : 1)
      return
    }
    if (isChoiceKind(ed.kind)) {
      const shown = shownChoices(ed)
      const add = addFor(ed, shown)
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        const hi = Math.max(0, Math.min(shown.length - (add ? 0 : 1), ed.hi + (e.key === 'ArrowDown' ? 1 : -1)))
        setEditing({ ...ed, hi })
      } else if (e.key === 'Enter' && plain && add && ed.hi >= shown.length) {
        e.preventDefault()
        addPicked(ed, add)
      } else if (e.key === 'Enter' && plain) {
        e.preventDefault()
        commit()
        moveBy(1, 0)
      } else if (e.key === ' ' && ed.kind === 'multi') {
        e.preventDefault()
        toggle(shown[ed.hi])
      }
      return
    }
    if (e.key === 'Enter') {
      e.preventDefault()
      if (e.altKey) {
        if (ed.kind === 'longtext') {
          const sink = e.currentTarget
          sink.setRangeText('\n', sink.selectionStart, sink.selectionEnd, 'end')
          grow()
        }
        return
      }
      commit()
      if (!e.ctrlKey && !e.metaKey) moveBy(e.shiftKey ? -1 : 1, 0)
      return
    }
    const arrow = ARROWS[e.key]
    if (arrow && ed.mode === 'enter' && plain) {
      e.preventDefault()
      commit()
      moveBy(arrow[0], arrow[1], e.shiftKey)
    }
  }

  const onIdleKey = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const ne = e.nativeEvent
    const arrow = ARROWS[e.key]
    if (arrow && !e.altKey && !e.ctrlKey && !e.metaKey) {
      e.preventDefault()
      moveBy(arrow[0], arrow[1], e.shiftKey)
    } else if (e.key === 'Tab' && !e.altKey && !e.ctrlKey && !e.metaKey) {
      e.preventDefault()
      moveBy(0, e.shiftKey ? -1 : 1)
    } else if ((e.key === 'Home' || e.key === 'End') && !e.altKey && !e.ctrlKey && !e.metaKey) {
      e.preventDefault()
      const s0 = getSel()
      select(moveTo(s0, { r: s0.focus.r, c: e.key === 'Home' ? 0 : latest.current.bounds.cols - 1 }, e.shiftKey, latest.current.bounds))
    } else if (matches(ne, keymap.toFirstRow) || matches(ne, keymap.toLastRow) || matches(ne, keymap.toFirstCell) || matches(ne, keymap.toLastCell)) {
      e.preventDefault()
      const s0 = getSel()
      const b = latest.current.bounds
      const last = { r: Math.max(0, b.rows - 1), c: Math.max(0, b.cols - 1) }
      const to = matches(ne, keymap.toFirstRow) ? { r: 0, c: s0.focus.c }
        : matches(ne, keymap.toLastRow) ? { r: last.r, c: s0.focus.c }
        : matches(ne, keymap.toFirstCell) ? { r: 0, c: 0 } : last
      select(moveTo(s0, to, e.shiftKey, b))
    } else if ((e.key === 'PageDown' || e.key === 'PageUp') && !e.altKey && !e.ctrlKey && !e.metaKey) {
      e.preventDefault()
      const page = Math.max(1, Math.floor(((scrollRef.current?.clientHeight ?? 0) - HEADER_HEIGHT) / ROW_H) - 1)
      moveBy(e.key === 'PageDown' ? page : -page, 0, e.shiftKey)
    } else if (matches(ne, keymap.openDetail) || matches(ne, keymap.openDetailWindow)) {
      e.preventDefault()
      const id = latest.current.rows[getSel().focus.r]?.id
      if (id !== undefined) latest.current.onOpenDetail?.(id, matches(ne, keymap.openDetailWindow))
    } else if (matches(ne, keymap.comment)) {
      e.preventDefault()
      const t = commentTarget(getSel(), latest.current.rows, latest.current.dataCols)
      if (t === 'unsaved') latest.current.notify?.('저장된 행에만 댓글을 달 수 있습니다.')
      else if (t) latest.current.onComment?.(t.itemId, t.field)
    } else if (lostEdit.swallows(ne)) {
      e.preventDefault()
    } else if (matches(ne, keymap.editCell)) {
      e.preventDefault()
      beginEdit('edit', false)
    } else if (matches(ne, keymap.selectAll)) {
      e.preventDefault()
      setSel(selectAll(latest.current.bounds))
    } else if (matches(ne, keymap.find) || matches(ne, keymap.replace)) {
      e.preventDefault()
      find.open(matches(ne, keymap.replace) ? 'replace' : 'find')
    } else if (matches(ne, keymap.columnMenu)) {
      e.preventDefault()
      openColumnMenu()
    } else if (actions.runKey(ne)) {
      e.preventDefault()
    } else if (e.key === 'Escape') {
      const f = getSel().focus
      setSel(single(f.r, f.c))
      lostEdit.close()
    }
  }

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (isImeKey(e)) return // the IME owns this key
    const ed = editRef.current
    if (ed) onEditKey(e, ed)
    else onIdleKey(e)
  }

  const onInput = (e: React.FormEvent<HTMLTextAreaElement>) => {
    const ed = editRef.current
    if (ed) {
      if (isChoiceKind(ed.kind)) setEditing({ ...ed, filter: e.currentTarget.value, hi: 0 })
      else grow()
      return
    }
    if (richRef.current) return // typed on while the dialog opens: it reads the sink's text
    if ((e.nativeEvent as InputEvent).isComposing) return // compositionstart decided; a read-only cell clears at its end
    if (lostEdit.blocked() || !beginEdit('enter', true)) clearSink()
  }

  const onCompositionStart = () => {
    if (!editRef.current && !richRef.current && !lostEdit.blocked()) beginEdit('enter', true)
  }

  const onCompositionEnd = () => {
    if (!editRef.current && !richRef.current) clearSink() // composed over a read-only cell
  }

  const onBlur = () => {
    setFocused(false)
    if (editRef.current && document.hasFocus()) commit() // not when the whole window lost focus
  }

  // keymap.copy / keymap.paste arrive as the browser's copy and paste events on the sink; while editing they are the
  // editor's own.
  const onCopy = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    if (editRef.current) return
    e.preventDefault()
    const text = actions.copy()
    e.clipboardData.setData('text/plain', text)
    platform.writeClipboardText(text).catch(() => {}) // the event's data is enough where this is not allowed
  }

  const onPaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    if (editRef.current) return
    e.preventDefault()
    if (lostEdit.blocked()) return // meant for the deleted row
    const image = pastedImage(e.clipboardData) // a screenshot (no text): to the active row's item
    if (image) {
      const { rows: rs, store: st, notify: say } = latest.current
      attachPastedImage(rs[getSel().focus.r]?.id, image, st, say)
    } else {
      actions.paste(e.clipboardData.getData('text/plain'))
    }
  }

  useImperativeHandle(ref, () => ({
    insertRow: () => {
      if (editRef.current) commit()
      actions.insertRow()
      focusSink()
    },
    focus: () => focusSink(),
    goTo: (itemId, key) => {
      const r = latest.current.ix.rowOf.get(itemId)
      if (r === undefined) return
      if (editRef.current) commit()
      const c = Math.max(0, key === null ? 0 : latest.current.dataCols.findIndex((col) => col.key === key))
      setSel(single(r, c))
      ensureVisibleRef.current({ r, c })
    },
    spot: () => {
      const { id, key } = posRef.current.focus
      const el = scrollRef.current
      return el && id !== null && key !== null ? { id, key, top: el.scrollTop, left: el.scrollLeft } : null
    },
    restore: (spot) => {
      const r = latest.current.ix.rowOf.get(spot.id)
      if (r !== undefined) setSel(single(r, Math.max(0, latest.current.dataCols.findIndex((col) => col.key === spot.key))))
      const el = scrollRef.current
      if (!el) return
      el.scrollTop = spot.top
      el.scrollLeft = spot.left
    },
    selectedIds: () => {
      const { r1, r2 } = range(getSel())
      return latest.current.rows.slice(Math.max(0, r1), r2 + 1).map((row) => row.id).filter((id) => id > 0)
    },
  }), [actions, setSel]) // commit reads refs

  // ---- mouse

  const dragging = useRef<'cells' | 'rows' | null>(null)
  // A pressed cell comes whole into view when the press ends, not when it starts: scrolling under a pressed pointer
  // would take the click (a chip's) somewhere else.
  useEffect(() => {
    const up = () => {
      if (dragging.current === 'cells') ensureVisibleRef.current(getSel().focus)
      dragging.current = null
    }
    window.addEventListener('mouseup', up)
    return () => window.removeEventListener('mouseup', up)
  }, []) // getSel and ensureVisible go through refs
  const rowDrag = useRowDrag({
    scrollRef,
    headerHeight: HEADER_HEIGHT,
    rowAt: (y) => {
      const { geom: g, rows: all } = latest.current
      let lo = 0
      let hi = g.disp.count
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1
        if (g.topOf(mid) <= y) lo = mid
        else hi = mid - 1
      }
      const b = lo < g.disp.count && y - g.topOf(lo) > g.sizeOf(lo) / 2 ? lo + 1 : lo
      for (let d = b; d < g.disp.count; d++) {
        const at = g.disp.at(d)
        if (at >= 0) return at
      }
      return all.length
    },
    onDrop: (r1, r2, at) => actions.moveRows(r1, r2, at),
  })

  /** A row number: selects the row (Shift extends); on a selected whole row it starts moving the selected rows. */
  const onRowHeaderDown = (e: React.MouseEvent, r: number) => {
    e.preventDefault()
    if (editRef.current) commit()
    focusSink()
    const b = latest.current.bounds
    const s0 = getSel()
    const g = range(s0)
    const wholeRows = g.c1 === 0 && g.c2 === b.cols - 1
    if (!latest.current.sorted && wholeRows && !e.shiftKey && r >= g.r1 && r <= g.r2) {
      rowDrag.start(g.r1, g.r2)
      return
    }
    setSel({ anchor: { r: e.shiftKey ? s0.anchor.r : r, c: 0 }, focus: { r, c: Math.max(0, b.cols - 1) } })
    dragging.current = 'rows'
  }

  const cellAt = (target: EventTarget): Cell | null => {
    const el = (target as HTMLElement).closest?.<HTMLElement>('[data-c]')
    return el ? { r: Number(el.dataset.r), c: Number(el.dataset.c) } : null
  }

  // A link cell is picked by its first click, chips and all, so codes can be typed into it; a chip opens 연결 보기 only
  // from the picked cell.
  const quietChip = useRef(false)

  const onMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0) return
    const rowHeader = (e.target as HTMLElement).closest?.<HTMLElement>('[data-rh]')
    if (rowHeader && (e.target as HTMLElement).closest('.grnopen')) {
      e.preventDefault()
      return openRow(Number(rowHeader.dataset.rh))
    }
    if (rowHeader) return onRowHeaderDown(e, Number(rowHeader.dataset.rh))
    const cell = cellAt(e.target)
    if (!cell) {
      if ((e.target as HTMLElement).closest('.ghead')) {
        e.preventDefault()
        focusSink()
      }
      return
    }
    e.preventDefault()
    const s0 = getSel()
    const picked = s0.anchor.r === cell.r && s0.anchor.c === cell.c && s0.focus.r === cell.r && s0.focus.c === cell.c
    quietChip.current = !picked && !!(e.target as HTMLElement).closest('.chip')
    if (editRef.current) commit()
    lostEdit.unblock()
    setSel(moveTo(s0, cell, e.shiftKey, latest.current.bounds))
    dragging.current = 'cells'
    focusSink()
  }

  const onMouseOver = (e: React.MouseEvent) => {
    if (!dragging.current || editRef.current) return
    if (dragging.current === 'rows') {
      const el = (e.target as HTMLElement).closest?.<HTMLElement>('[data-rh],[data-r]')
      const r = el ? Number(el.dataset.rh ?? el.dataset.r) : NaN
      const s0 = getSel()
      if (!Number.isNaN(r) && r !== s0.focus.r) setSel({ anchor: s0.anchor, focus: { r, c: s0.focus.c } })
      return
    }
    const cell = cellAt(e.target)
    const s0 = getSel()
    if (cell && (cell.r !== s0.focus.r || cell.c !== s0.focus.c)) setSel(moveTo(s0, cell, true, latest.current.bounds))
  }

  // Mouse users have no Mod+Enter: the row number's ↗ and a double-click on the row number open 상세.
  const openRow = (r: number) => {
    const id = latest.current.rows[r]?.id
    if (id !== undefined) latest.current.onOpenDetail?.(id, false)
  }

  const onDoubleClick = (e: React.MouseEvent) => {
    const rowHeader = (e.target as HTMLElement).closest?.<HTMLElement>('[data-rh]')
    if (rowHeader) return openRow(Number(rowHeader.dataset.rh))
    if (cellAt(e.target) && !editRef.current) beginEdit('edit', false)
  }

  // ---- render

  const cur = toSel(pos, ix)
  const curRange = range(cur)
  const selRows = curRange.r2 - curRange.r1 + 1
  const rng = range(cur)
  const multiCell = rng.r1 !== rng.r2 || rng.c1 !== rng.c2
  const vCols = colV.getVirtualItems()
  const scrolling = vCols.filter((v) => v.index >= frozenCount)
  const colIdxKey = scrolling.map((v) => v.index).join(',')
  const colIdx = useMemo(
    () => [...Array.from({ length: frozenCount }, (_, i) => i), ...(colIdxKey ? colIdxKey.split(',').map(Number) : [])],
    [frozenCount, colIdxKey],
  )
  const scrollLeft = colV.scrollOffset ?? 0
  const rowTop = (r: number) => HEADER_HEIGHT + topOf(disp.displayOf(r))
  const rowSize = (r: number) => sizeOf(disp.displayOf(r))

  /** Where a range of data cells is drawn in the scroll content; null when its right edge is under the frozen columns. */
  const boxOf = (g: Range): Box | null => {
    const l = g.c1 + lead
    const r = g.c2 + lead
    const x = (ci: number, edge: number) => (ci < frozenCount ? scrollLeft + offsets[edge] : offsets[edge])
    const left = x(l, l)
    const right = x(r, r + 1)
    if (r >= frozenCount && right < scrollLeft + frozenWidth) return null
    return { left, top: rowTop(g.r1), width: right - left, height: rowTop(g.r2) + rowSize(g.r2) - rowTop(g.r1) }
  }
  const cellAtPoint = (x: number, y: number): Cell | null => {
    const el = document.elementFromPoint(x, y)
    return el ? cellAt(el) : null
  }
  const drop = rowDrag.drop

  const editRow = editing ? ix.rowOf.get(editing.itemId) ?? cur.focus.r : cur.focus.r
  const editCol = editing ? Math.max(0, dataCols.findIndex((c) => c.key === editing.key)) : cur.focus.c
  const ci = editCol + lead
  const sinkLeft = ci < frozenCount ? scrollLeft + offsets[ci] : offsets[ci] ?? 0
  const sinkTop = rowTop(editRow)
  const sinkWidth = Math.max(columns[ci]?.width ?? 120, editing?.kind === 'longtext' ? 280 : editing ? 160 : 0)
  const sinkStyle: React.CSSProperties = {
    left: sinkLeft,
    top: sinkTop,
    width: sinkWidth,
    minHeight: editing?.kind === 'longtext' ? LONG_TEXT_HEIGHT : rowSize(editRow),
  }
  const editCol0 = editing ? dataCols[editCol] : undefined
  const choices = editing && editCol0 && isChoiceKind(editing.kind) ? filterChoices(choicesFor(editCol0, ctx), editing.filter) : null
  const choiceAdd = editing && choices ? addFor(editing, choices) : null

  return (
    <div className="gridbox">
      {find.bar}
      {rich && <RichCellDialog col={rich.col} item={rich.item} typed={rich.typed} upload={richUpload(rich.item)} onSave={saveRich} onClose={closeRich} />}
      {leaving && (
        <LeaveDoneDialog done={leaving.done} to={String(leaving.edit.value)} onSubmit={leaveDone} onClose={() => {
          setLeaving(null)
          focusSink()
        }} />
      )}
      {trashing && (
        <ConfirmDialog title={`${trashing.rows.toLocaleString('ko-KR')}건을 휴지통으로 옮길까요?`} submitLabel="휴지통으로"
          note="걸린 연결도 함께 보이지 않게 됩니다. 휴지통에서 되살리면 연결도 돌아옵니다."
          onConfirm={async () => {
            trashing.answer(true)
            return null
          }}
          onClose={() => {
            trashing.answer(false) // after 휴지통으로 the answer is already given
            setTrashing(null)
            focusSink()
          }} />
      )}
      {lost && (
        <LostEdit text={lost.text} onClose={() => {
          lostEdit.close()
          focusSink()
        }} />
      )}
      {selRows > 1 && <div className="selcount" role="status" aria-label="선택한 행">{selRows.toLocaleString()}행 선택</div>}
      <div ref={scrollRef} className="grid" role="grid" aria-label={label} aria-rowcount={disp.count + 1} aria-colcount={columns.length}
        data-active={rows[cur.focus.r] ? `${cur.focus.r}:${dataCols[cur.focus.c]?.key ?? ''}` : ''} data-movable={!sorted || undefined}
        data-lines={rowLines}
        style={{ '--frozen-w': `${frozenWidth}px` } as React.CSSProperties}
        onMouseDown={onMouseDown} onMouseOver={onMouseOver} onDoubleClick={onDoubleClick}
        onClickCapture={(e) => {
          if (quietChip.current && (e.target as HTMLElement).closest('.chip')) e.stopPropagation()
          quietChip.current = false
        }}
        onClick={(e) => {
          // A code link: the click opens 상세 beside the list; Ctrl+click and a middle click are the browser's (a new tab).
          if (!(e.target as HTMLElement).closest?.('a.gcode') || e.ctrlKey || e.metaKey) return
          e.preventDefault()
          const cell = cellAt(e.target)
          if (cell && !e.shiftKey) openRow(cell.r)
        }}>
        <div className="ginner" style={{ width: contentWidth, height: HEADER_HEIGHT + rowV.getTotalSize() }}>
          <HeaderRow columns={columns} colIdx={colIdx} frozenCount={frozenCount} offsets={offsets} lead={lead} width={totalWidth}
            height={HEADER_HEIGHT} scrollRef={scrollRef} controls={header} bizName={(id) => ctx.bizById.get(id)?.name} />
          {rows.length === 0 && <p className="gempty meta">항목이 없습니다.</p>}
          {rowV.getVirtualItems().map((vr) => {
            const at = disp.at(vr.index)
            if (at < 0 && -1 - at < groups.length) {
              const g = groups[-1 - at]
              return <GroupRow key={`g:${g.key}`} group={g} ariaRow={vr.index + 2} top={HEADER_HEIGHT + vr.start} height={vr.size}
                width={totalWidth} colCount={columns.length} />
            }
            if (at < 0) {
              const s = subRows[-1 - at - groups.length]
              return <SubLine key={`s:${s.key}`} sub={s} ariaRow={vr.index + 2} top={HEADER_HEIGHT + vr.start} height={vr.size}
                width={totalWidth} colCount={columns.length} indent={lead > 0 ? columns[0].width : 0} onOpen={onOpenSub} />
            }
            const r = at
            const inRows = r >= rng.r1 && r <= rng.r2
            return (
              <Row key={rows[r].id} item={rows[r]} r={r} ariaRow={vr.index + 2} top={HEADER_HEIGHT + vr.start} height={vr.size} width={totalWidth}
                columns={columns} colIdx={colIdx} frozenCount={frozenCount} offsets={offsets} lead={lead}
                selC1={inRows && multiCell ? rng.c1 : -1} selC2={inRows && multiCell ? rng.c2 : -1} rowSel={inRows}
                curC={r === cur.focus.r ? cur.focus.c : -1} pending={pending} rejected={rejected} found={find.found} lines={rowLines} ctx={ctx} rights={rights}
                codeLink={!!onOpenDetail && codeLinks}
                comments={counts.get(rows[r].id)} attachments={files.get(rows[r].id)} impact={flags.get(rows[r].id)} ai={marks.get(rows[r].id)} />
            )
          })}
          <textarea ref={sinkRef} className={editing ? 'sink on' : 'sink'} aria-label="셀 입력" rows={1} spellCheck={false}
            autoComplete="off" autoCorrect="off" autoCapitalize="off" style={sinkStyle}
            onKeyDown={onKeyDown} onInput={onInput} onCompositionStart={onCompositionStart} onCompositionEnd={onCompositionEnd}
            onFocus={() => setFocused(true)} onBlur={onBlur} onCopy={onCopy} onPaste={onPaste} />
          <PresenceLayer marks={presence} ix={ix} boxOf={boxOf} />
          {!editing && rows.length > 0 && (
            <FillHandle source={rng} bounds={bounds} boxOf={boxOf} cellAt={cellAtPoint}
              onFill={(target, copyOnly) => actions.fill(range(getSel()), target, copyOnly)} onAutoFill={() => actions.autoFill()} />
          )}
          {drop && (drop.at < drop.r1 || drop.at > drop.r2 + 1) && (
            <div className="growdrop" aria-hidden="true" style={{ top: rowTop(drop.at) - 1, width: totalWidth }} />
          )}
          {editing && choices && (
            <ChoiceList choices={choices} highlighted={editing.hi} checked={editing.checked} multi={editing.kind === 'multi'}
              style={{ left: sinkLeft, top: sinkTop + rowSize(editRow), minWidth: sinkWidth }}
              onHover={(hi) => setEditing({ ...editing, hi })}
              onPick={(c) => (editing.kind === 'multi' ? toggle(c) : commit(c))}
              add={choiceAdd} onAdd={() => choiceAdd && addPicked(editing, choiceAdd)} />
          )}
        </div>
      </div>
    </div>
  )
}
