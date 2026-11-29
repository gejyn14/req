import type { ItemDto, ItemLabel, LinkCellEdit, LinkCellRestore, LinkCellsAnswer } from '../api/types'
import { josa } from '../josa'
import { keymap, matches } from '../keymap'
import { SIGN_OFF, type ListRights } from '../permissions'
import { fieldValue, isBlank, sameValue } from '../sync/fields'
import type { CellEdit, ListSnapshot, LocalBatch, LocalNewItem } from '../sync/ListStore'
import type { NoticeAction } from '../sync/SyncContext'
import type { SelAnchor } from './anchor'
import { cellText, isLinkKey, linkText, type CellContext } from './cells'
import { ORIGIN_RULE, type ColumnDef } from './columns'
import { autoFillEnd, planFill } from './fillPlan'
import { domainOf, MAX_CELLS, PasteTooLarge, planPaste, type RawCell } from './pastePlan'
import type { CreatedRow } from './pins'
import { range, type Range, type Sel } from './selection'
import { parseTsv, toTsv } from './tsv'
import { UndoStack, type UndoEdit, type UndoGroup, type UndoMove, type UndoResult } from './undo'

/** What the grid needs of its list's store (ListStore): the one write path, and what undo follows. */
export interface GridStore {
  /** The batch's op; null when the store refused it whole (too big to send), having said so. */
  applyBatch(b: LocalBatch): string | null
  getSnapshot(): Pick<ListSnapshot, 'byId'>
  tempIdsOf(op: string): number[]
  realIdOf(id: number): number | null
  serverValue(itemId: number, field: string): unknown
  onTempMapped(cb: (temp: number, real: number | null) => void): () => void
  /** `rejectedCells`: how many of the op's cells the server refused; `codes` and `messages`: why, one per refused cell. */
  onSettled(cb: (op: string, rejectedCells: number, codes: readonly string[], messages: readonly string[]) => void): () => void
  /** Link cells (F22), all in one request: the answer, or null when the request failed whole (the store said why). */
  applyLinkCells(cells: LinkCellEdit[]): Promise<LinkCellsAnswer | null>
  /** 되돌리기 of removed links: linked again by id, in one request. */
  restoreLinks(cells: LinkCellRestore[]): Promise<LinkCellsAnswer | null>
}

/** The list a grid shows, for the rows it creates. */
export interface GridList {
  type: string
  /** The parent of a child list scoped to one parent; null otherwise. */
  parent: number | null
  /** A child type: created rows need a parent and take its 업무. */
  child: boolean
  /** The selected 업무 (null = 전체): created rows get it unless they name one. */
  bizId: number | null
}

/** The grid as last rendered. */
export interface GridView {
  rows: ItemDto[]
  /** Data columns: no row header. */
  cols: ColumnDef[]
  ctx: CellContext
  sel: Sel
  /** A sorted view: dragging rows cannot mean a position. */
  sorted: boolean
  /** What the user may change and add (permissions.ts); without it, everything. The server checks again. */
  rights?: ListRights
}

export interface GridActionsDeps {
  store: GridStore
  list: () => GridList
  view: () => GridView
  notify: (text: string, action?: NoticeAction) => void
  /** Puts the selection on cells by row id; a created row's temp id is fine. */
  setAnchor: (s: SelAnchor) => void
  /** Rows this grid just created (행 추가, a paste past the end), by temp id: the list pins them (see pins.ts). */
  created?: (rows: CreatedRow[]) => void
  /** Asks before several rows go to the 휴지통: true to go on. Without it they go at once. */
  confirmDelete?: (rows: number) => Promise<boolean>
}

const TOO_MANY = '한 번에 10,000칸까지 바꿀 수 있습니다.'
const NOTHING_TO_REPLACE = '바꿀 칸이 없습니다.'
const skippedText = (n: number) => `다른 사람이 바꾼 ${n}칸은 되돌리지 않았습니다.`
const count = (n: number) => n.toLocaleString('ko-KR')
const replacedText = (done: number, refused: number) =>
  [done || !refused ? `${count(done)}칸을 바꿨습니다.` : '', refused ? `${count(refused)}칸은 바꾸지 못했습니다.` : ''].filter(Boolean).join(' ')
const NO_RIGHT_CELLS = (n: number) => `권한이 없는 ${count(n)}칸은 건너뛰었습니다.`
const NO_RIGHT_ROWS = (n: number) => `행을 추가할 권한이 없어 ${count(n)}행은 붙여 넣지 않았습니다.`
const NO_RIGHT_ROW = '이 목록에 행을 추가할 권한이 없습니다.'
const NO_RIGHT_DELETE = (n: number) => `삭제할 권한이 없는 ${count(n)}행은 건너뛰었습니다.`
/** "SUU2RT704 예금 잔액 조회를 휴지통으로 옮겼습니다": one row by its code and name, several by their number. */
function trashedText(picked: ItemDto[]): string {
  if (picked.length !== 1) return `${count(picked.length)}건을 휴지통으로 옮겼습니다.`
  const words = [picked[0].code, picked[0].name].filter((w): w is string => !!w).join(' ')
  return words ? `${words}${josa(words, '을/를')} 휴지통으로 옮겼습니다.` : '1행을 휴지통으로 옮겼습니다.'
}
/** Server refusal codes a notice can name the reason of, and what to do then. */
const REFUSED_WHY: Record<string, string> = {
  INVALID_CHOICE: '선택지에 없어 ',
  BLANK_REQUIRED: '필수 칸이 비어 있어 ',
  REASON_REQUIRED: '사유가 없어 ',
}
const REFUSED_NEXT: Record<string, string> = {
  BLANK_REQUIRED: ' 빨간 칸에 마우스를 올리면 비어 있는 칸이 보입니다.',
  REASON_REQUIRED: ' 상태 칸을 하나씩 바꾸면 사유를 묻습니다.',
}
/** Codes whose server message says what to do: one cell refused for them shows the message itself (req.flow.Transitions). */
const SAYS_ITSELF = new Set(['BLANK_REQUIRED', 'REASON_REQUIRED'])

/** Why nothing can be put in the column, for the columns whose reason a person would not guess. */
export function whyReadOnly(col: ColumnDef): string | null {
  if (col.key === 'originLabel') return ORIGIN_RULE
  return null
}

/** The codes of a link cell's text, each once (req.link.LinkCells.parse). */
const codesOf = (text: string) => new Set(text.split(/[,;\s，、；]+/).filter((c) => c !== ''))

/** Two link cell texts that name the same codes, whatever the separators and order. */
function sameCodes(a: string, b: string): boolean {
  const x = codesOf(a)
  const y = codesOf(b)
  return x.size === y.size && [...x].every((c) => y.has(c))
}

/** Why a pasted row past the end took no links. */
export const NEW_ROW_LINKS = '새 행의 연결은 행이 저장된 뒤에 넣습니다.'

/** How many codes a link notice names before 외 n건. */
const NAMED = 5
const namedCodes = (labels: ItemLabel[]) =>
  labels.slice(0, NAMED).map((l) => l.code).join(', ') + (labels.length > NAMED ? ` 외 ${count(labels.length - NAMED)}건` : '')

/** Of `total` cells put in, `left` went nowhere, for the reasons `why` (a paragraph, or empty). */
function notEntered(total: number, left: number, why: string): string {
  if (total === left && why) return why
  return `${count(total)}칸 중 ${count(left)}칸은 넣지 않았습니다.${why ? ` ${why}` : ''}`
}

/** After the server's answer: of `sent` cells, `refused` were not stored, for `codes` (in words, `messages`). */
function refusedText(sent: number, refused: number, codes: readonly string[], messages: readonly string[] = []): string {
  const one = codes.length > 0 && codes.length === refused && codes.every((c) => c === codes[0]) ? codes[0] : undefined
  if (one !== undefined && refused === 1 && SAYS_ITSELF.has(one) && messages[0]) return messages[0]
  const why = one === undefined ? undefined : REFUSED_WHY[one]
  return why !== undefined ? `${count(sent)}칸 중 ${count(refused)}칸은 ${why}넣지 않았습니다.${REFUSED_NEXT[one!] ?? ''}`
    : `${count(sent)}칸 중 ${count(refused)}칸은 넣지 않았습니다. 빨간 칸에 마우스를 올리면 까닭이 보입니다.`
}

/** The last copy made in this app (any grid): its text, and the stored values of id and list columns behind it. */
let lastCopy: { text: string; raw: (RawCell | null)[][] } | null = null

export function forgetCopy(): void {
  lastCopy = null
}

/** Clipboard text as compared with our own copy: the OS may change line ends or add a last one. */
const clipKey = (t: string) => t.replace(/\r\n?/g, '\n').replace(/\n$/, '')

function isEmptyBatch(b: LocalBatch): boolean {
  return !b.creates?.length && !b.edits?.length && !b.deletes?.length && !b.restores?.length && !b.moves?.length
}

/** A pasted value that would not change the cell: the same text it shows (a link cell: the same codes), or blank onto blank. */
function unchanged(item: ItemDto, col: ColumnDef, value: unknown, ctx: CellContext): boolean {
  if (col.kind === 'link') return sameCodes(String(value ?? ''), cellText(col, item, ctx))
  const now = fieldValue(item, col.key)
  if (typeof value !== 'string') return sameValue(now, value)
  const t = value.replace(/\r\n?/g, '\n').trim()
  return t === '' ? isBlank(now) : t === cellText(col, item, ctx)
}

/**
 * The grid's clipboard, fill, clear, row and undo actions, free of React. Each action is one batch through the store
 * and one undo group; the group's ids follow the store's temp → real mapping, and its values settle to what the server
 * stored when the batch is acked (see {@link attach}).
 */
export class GridActions {
  readonly undoStack = new UndoStack()
  /** The cells each 모두 바꾸기 still waiting for its answer sent, and those it left out for want of the right. */
  private readonly replacing = new Map<string, { sent: number; skipped: number }>()
  /** The cells each paste and fill still waiting for its answer sent. */
  private readonly entering = new Map<string, number>()
  /** The editor commits still waiting for their answer: a status cell refused for 작성완료 says why (SAYS_ITSELF). */
  private readonly committed = new Set<string>()
  /** Names the undo groups of link cells, which no batch op names. */
  private linkOps = 0

  constructor(private readonly d: GridActionsDeps) {}

  /** Keeps the undo stack in step with the store; returns the unsubscriber. */
  attach(): () => void {
    const { store } = this.d
    const offs = [
      store.onTempMapped((temp, real) => (real === null ? this.undoStack.drop(temp) : this.undoStack.remap(temp, real))),
      store.onSettled((op, refused, codes, messages) => {
        this.undoStack.settle(op, (id, f) => store.serverValue(id, f))
        const sent = this.entering.get(op)
        if (sent !== undefined) {
          this.entering.delete(op)
          if (refused > 0) this.d.notify(refusedText(sent, refused, codes, messages))
        }
        if (this.committed.delete(op) && refused === 1 && SAYS_ITSELF.has(codes[0]) && messages[0]) this.d.notify(messages[0])
        const r = this.replacing.get(op)
        if (r === undefined) return
        this.replacing.delete(op)
        this.d.notify(replacedText(r.sent - refused, refused + r.skipped))
      }),
    ]
    return () => offs.forEach((off) => off())
  }

  /** What a cell shows now, pending edits included (a link cell: its codes): undo compares against it. */
  private readonly current = (itemId: number, field: string): unknown => {
    const it = this.d.store.getSnapshot().byId.get(itemId)
    if (!it) return undefined
    return isLinkKey(field) ? linkText(field, it, this.d.view().ctx) : fieldValue(it, field)
  }

  /**
   * Sends the link cells among `edits` as one link request and one undo group of their own, and gives back the rest.
   * A link cell has no stored value: it holds codes, and the server makes the item's links follow them.
   */
  private takeLinks(edits: CellEdit[]): CellEdit[] {
    const links = edits.filter((e) => isLinkKey(e.field))
    if (!links.length) return edits
    const group = links.map((e) => ({ itemId: e.itemId, field: e.field, before: this.current(e.itemId, e.field) ?? '', after: String(e.value ?? '') }))
    const op = `links:${++this.linkOps}`
    this.undoStack.push({ edits: group, createdIds: [], deletedIds: [], op })
    void this.sendLinks(group.map((e) => ({ itemId: e.itemId, column: e.field, text: e.after })), op)
    return edits.filter((e) => !isLinkKey(e.field))
  }

  /** One link request; once answered, the undo group `op` settles to what the cells hold, and a toast says what changed. */
  private async sendLinks(cells: LinkCellEdit[], op: string): Promise<void> {
    const answer = await this.d.store.applyLinkCells(cells)
    if (!answer) return
    const held = new Map(answer.cells.map((c) => [`${c.itemId}|${c.column}`, c.codes.map((l) => l.code).join(', ')]))
    this.undoStack.settle(op, (id, f) => held.get(`${id}|${f}`) ?? this.current(id, f))
    this.sayLinks(answer, cells.length)
  }

  /**
   * "연결 추가 3 · 연결 삭제 2: REQ-H-00947, REQ-H-00951", with 되돌리기 that links the removed ones again (the adds
   * stay), and the cells refused with the reason. Nothing when nothing changed.
   */
  private sayLinks(answer: LinkCellsAnswer, sent: number): void {
    const added = answer.cells.reduce((n, c) => n + c.added.length, 0)
    const removed = answer.cells.flatMap((c) => c.removed)
    const refused = answer.cells.filter((c) => c.error)
    const said: string[] = []
    if (added) said.push(`연결 추가 ${count(added)}`)
    if (removed.length) said.push(`연결 삭제 ${count(removed.length)}: ${namedCodes(removed)}`)
    if (refused.length) {
      const why = new Set(refused.map((c) => c.error!.message))
      said.push(`${count(sent)}칸 중 ${count(refused.length)}칸은 넣지 않았습니다. ${why.size === 1 ? [...why][0] : '빨간 칸에 마우스를 올리면 까닭이 보입니다.'}`)
    }
    if (!said.length) return
    const back: LinkCellRestore[] = answer.cells.filter((c) => c.removed.length)
      .map((c) => ({ itemId: c.itemId, column: c.column, ids: c.removed.map((l) => l.id) }))
    this.d.notify(said.join(' · '), back.length ? { label: '되돌리기', run: () => void this.restoreLinks(back, removed.length) } : undefined)
  }

  /** 되돌리기 of a link toast: the removed links again, in one request. */
  private async restoreLinks(cells: LinkCellRestore[], n: number): Promise<void> {
    const answer = await this.d.store.restoreLinks(cells)
    if (!answer) return
    const back = answer.cells.reduce((k, c) => k + c.added.length, 0)
    const refused = answer.cells.find((c) => c.error)
    this.d.notify(refused ? `연결 ${count(n)}건 중 ${count(n - back)}건은 다시 걸지 못했습니다. ${refused.error!.message}`
      : `연결 ${count(back)}건을 다시 걸었습니다.`)
  }

  private apply(batch: LocalBatch, group: Omit<UndoGroup, 'createdIds'>): string | null {
    if (isEmptyBatch(batch)) return null
    const op = this.d.store.applyBatch(batch)
    if (op === null) return null
    this.undoStack.push({ ...group, createdIds: this.d.store.tempIdsOf(op), op })
    return op
  }

  private applyEdits(edits: CellEdit[], extra: LocalBatch = {}): string | null {
    const undo: UndoEdit[] = edits.map((e) => ({
      itemId: e.itemId, field: e.field, before: this.current(e.itemId, e.field), after: 'local' in e ? e.local : e.value,
    }))
    return this.apply({ ...extra, ...(edits.length ? { edits } : {}) }, { edits: undo, deletedIds: [] })
  }

  /** The edits of cells the user may change (all without rights), and how many were left out. */
  private allowed(edits: CellEdit[], byId?: ReadonlyMap<number, ItemDto>): { edits: CellEdit[]; skipped: number } {
    const { rows, rights } = this.d.view()
    if (!rights) return { edits, skipped: 0 }
    const items = byId ?? new Map(rows.map((r) => [r.id, r]))
    const ok = edits.filter((e) => {
      const item = items.get(e.itemId)
      return item === undefined || rights.cell(item, e.field, e.value)
    })
    return { edits: ok, skipped: edits.length - ok.length }
  }

  /** Edits of cells the user may change, the others left out and counted in a notice. */
  private applyAllowed(edits: CellEdit[]): void {
    const { edits: ok, skipped } = this.allowed(edits)
    this.applyEdits(this.takeLinks(ok))
    if (skipped) this.d.notify(NO_RIGHT_CELLS(skipped))
  }

  private selectRange(g: Range): void {
    const { rows, cols } = this.d.view()
    const at = (r: number, c: number) => ({ id: rows[r]?.id ?? null, key: cols[c]?.key ?? null, r, c })
    const r2 = Math.min(g.r2, rows.length - 1)
    this.d.setAnchor({ anchor: at(g.r1, g.c1), focus: at(r2, g.c2) })
  }

  /** An editor commit; a value the user may not set (확정 by one who may not sign off) is left out with why. */
  commit(edits: CellEdit[]): void {
    const { edits: ok, skipped } = this.allowed(edits)
    const op = this.applyEdits(this.takeLinks(ok))
    if (op !== null) this.committed.add(op)
    if (skipped) this.d.notify(SIGN_OFF)
  }

  /** The selection as Excel text (what the cells show); remembered so pasting it back keeps ids exact. */
  copy(): string {
    const { rows, cols, ctx, sel } = this.d.view()
    const g = range(sel)
    const text: string[][] = []
    const raw: (RawCell | null)[][] = []
    for (let r = g.r1; r <= Math.min(g.r2, rows.length - 1); r++) {
      const t: string[] = []
      const w: (RawCell | null)[] = []
      for (let c = g.c1; c <= Math.min(g.c2, cols.length - 1); c++) {
        const col = cols[c]
        const domain = domainOf(col)
        t.push(cellText(col, rows[r], ctx))
        w.push(domain ? { domain, value: fieldValue(rows[r], col.key) ?? null } : null)
      }
      text.push(t)
      raw.push(w)
    }
    const out = toTsv(text)
    lastCopy = { text: clipKey(out), raw }
    return out
  }

  /**
   * Excel text into the selection (see planPaste); cells that would not change are left out. No text at all (only an
   * image on the clipboard) pastes nothing: an Excel blank cell arrives as a line break, not as ''.
   */
  paste(text: string): void {
    if (text === '') return
    const { rows, cols, ctx, sel } = this.d.view()
    const list = this.d.list()
    const clip = parseTsv(text)
    const g = range(sel)
    let plan
    try {
      plan = planPaste(g, clip, cols, rows.map((r) => r.id), {
        type: list.type,
        child: list.child,
        bizId: list.bizId,
        parentId: list.child ? list.parent ?? rows.at(-1)?.parentId ?? null : undefined,
        raw: lastCopy?.text === clipKey(text) ? lastCopy.raw : undefined,
      })
    } catch (e) {
      if (!(e instanceof PasteTooLarge)) throw e
      this.d.notify(e.message)
      return
    }
    const byId = new Map(rows.map((r) => [r.id, r]))
    const colOf = new Map(cols.map((c) => [c.key, c]))
    const { edits, skipped } = this.allowed(plan.edits.filter((e) => !unchanged(byId.get(e.itemId)!, colOf.get(e.field)!, e.value, ctx)), byId)
    // Rows past the end only where the user may add them: in the 업무 a create names by id, else the list's (a child
    // list's: its parent's, which the last row shares).
    const listBiz = list.child ? rows.at(-1)?.bizId ?? list.bizId : list.bizId
    const rights = this.d.view().rights
    const creates = !rights ? plan.creates
      : plan.creates.every((c) => rights.create(typeof c.values?.biz === 'number' ? c.values.biz : listBiz)) ? plan.creates : []
    const said = [skipped ? NO_RIGHT_CELLS(skipped) : '', creates.length < plan.creates.length ? NO_RIGHT_ROWS(plan.creates.length) : '']
    if (said.some(Boolean)) this.d.notify(said.filter(Boolean).join(' '))
    const left = plan.readOnly.filter((x) => x.itemId === null || !unchanged(byId.get(x.itemId)!, x.col, x.text, ctx))
    if (left.length) {
      const why = [...new Set(left.map((x) => (x.col.kind === 'link' && !x.col.readOnly ? NEW_ROW_LINKS : whyReadOnly(x.col))).filter((w) => w !== null))].join(' ')
      this.d.notify(notEntered(plan.cells, left.length, why))
    }
    const fields = this.takeLinks(edits)
    const op = this.applyEdits(fields, creates.length ? { creates } : {})
    if (op === null && fields.length === edits.length) return
    if (op !== null) this.entering.set(op, fields.length + creates.reduce((n, c) => n + Object.keys(c.values ?? {}).length, 0))
    const temps = op === null ? [] : this.d.store.tempIdsOf(op)
    if (temps.length) this.d.created?.(creates.map((c, k) => ({ id: temps[k], afterId: c.afterId ?? null })))
    const fill = clip.length === 1 && clip[0].length === 1
    const width = clip.reduce((m, r) => Math.max(m, r.length), 0)
    const r2 = fill ? g.r2 : g.r1 + clip.length - 1
    const c2 = Math.min(cols.length - 1, fill ? g.c2 : g.c1 + width - 1)
    const idAt = (r: number) => (r < rows.length ? rows[r].id : temps[r - rows.length] ?? null)
    this.d.setAnchor({
      anchor: { id: idAt(g.r1), key: cols[g.c1].key, r: g.r1, c: g.c1 },
      focus: { id: idAt(r2), key: cols[c2].key, r: r2, c: c2 },
    })
  }

  /** Ctrl+D: the top row of the selection into the rest of it; a one-row selection takes the row above. */
  fillDown(): void {
    const g = range(this.d.view().sel)
    if (g.r1 < g.r2) this.fill({ ...g, r2: g.r1 }, { ...g, r1: g.r1 + 1 }, true, false)
    else if (g.r1 > 0) this.fill({ ...g, r1: g.r1 - 1, r2: g.r1 - 1 }, g, true, false)
  }

  /** The fill handle: `target` from `source` (see planFill), then the two selected together. */
  fill(source: Range, target: Range, copyOnly: boolean, select = true): void {
    const { rows, cols, ctx } = this.d.view()
    const edits = planFill(source, target, cols, rows, { copyOnly, text: (item, col) => cellText(col, item, ctx) })
    if (edits.length > MAX_CELLS) {
      this.d.notify(TOO_MANY)
      return
    }
    const { edits: allowed, skipped } = this.allowed(edits)
    const ok = this.takeLinks(allowed)
    const op = this.applyEdits(ok)
    if (skipped) this.d.notify(NO_RIGHT_CELLS(skipped))
    if (op !== null) this.entering.set(op, ok.length)
    if (select) {
      this.selectRange({
        r1: Math.min(source.r1, target.r1), r2: Math.max(source.r2, target.r2),
        c1: Math.min(source.c1, target.c1), c2: Math.max(source.c2, target.c2),
      })
    }
  }

  /**
   * 모두 바꾸기 (see planReplace): one batch and one undo group, at most 10,000 cells. Once the server has answered, a
   * toast says how many cells changed and how many it refused.
   */
  replace(edits: CellEdit[]): void {
    if (edits.length > MAX_CELLS) {
      this.d.notify(TOO_MANY)
      return
    }
    if (!edits.length) {
      this.d.notify(NOTHING_TO_REPLACE)
      return
    }
    const { edits: ok, skipped } = this.allowed(edits)
    const op = this.applyEdits(ok)
    if (op !== null) this.replacing.set(op, { sent: ok.length, skipped })
    else this.d.notify(replacedText(0, skipped))
  }

  /** A double-click on the fill handle: down to the end of the filled block beside the selection. */
  autoFill(): void {
    const { rows, cols, ctx, sel } = this.d.view()
    const g = range(sel)
    const end = autoFillEnd(g, rows.length, (r, c) => c >= 0 && c < cols.length && cellText(cols[c], rows[r], ctx) !== '')
    if (end > g.r2) this.fill(g, { ...g, r1: g.r2 + 1, r2: end }, false)
  }

  /** Delete / Backspace: every editable cell of the selection but the code goes blank. */
  clear(): void {
    const { rows, cols, sel, ctx } = this.d.view()
    const g = range(sel)
    const edits: CellEdit[] = []
    for (let r = g.r1; r <= Math.min(g.r2, rows.length - 1); r++) {
      for (let c = g.c1; c <= Math.min(g.c2, cols.length - 1); c++) {
        const col = cols[c]
        if (col.readOnly || col.key === 'code') continue
        if (col.kind === 'link' ? linkText(col.key, rows[r], ctx) === '' : isBlank(fieldValue(rows[r], col.key))) continue
        edits.push({ itemId: rows[r].id, field: col.key, value: null })
      }
    }
    if (edits.length > MAX_CELLS) {
      this.d.notify(TOO_MANY)
      return
    }
    this.applyAllowed(edits)
  }

  /** 행 추가: a row right after the active one (or the first of an empty list), which then becomes active. */
  insertRow(): void {
    const { rows, cols, sel, rights } = this.d.view()
    const list = this.d.list()
    const active = rows[sel.focus.r]
    if (rights && !rights.create(list.child ? active?.bizId ?? list.bizId : list.bizId)) {
      this.d.notify(NO_RIGHT_ROW)
      return
    }
    const create: LocalNewItem & { type: string } = { type: list.type, afterId: active?.id ?? null }
    if (list.child) create.parentId = list.parent ?? active?.parentId ?? null
    else if (list.bizId !== null) create.values = { biz: list.bizId }
    const op = this.apply({ creates: [create] }, { edits: [], deletedIds: [] })
    if (op === null) return
    const id = this.d.store.tempIdsOf(op)[0] ?? null
    if (id !== null) this.d.created?.([{ id, afterId: create.afterId ?? null }])
    const c = Math.max(0, Math.min(sel.focus.c, cols.length - 1))
    const at = { id, key: cols[c]?.key ?? null, r: active ? sel.focus.r + 1 : 0, c }
    this.d.setAnchor({ anchor: at, focus: { ...at } })
  }

  /**
   * Mod+-: the selected rows the user may delete go to the 휴지통 (children with their parents); the rest are counted.
   * One row goes at once and says so, with 되돌리기; several are asked about first. A list is shared, so a slip shows.
   */
  deleteRows(): void {
    const { rows, sel, rights } = this.d.view()
    const g = range(sel)
    const picked = rows.slice(g.r1, g.r2 + 1)
    const going = picked.filter((r) => !rights || rights.remove(r))
    if (going.length < picked.length) this.d.notify(NO_RIGHT_DELETE(picked.length - going.length))
    if (!going.length) return
    if (going.length > 1 && this.d.confirmDelete) {
      void this.d.confirmDelete(going.length).then((yes) => yes && this.trash(going))
      return
    }
    this.trash(going)
  }

  private trash(going: ItemDto[]): void {
    const ids = going.map((r) => r.id)
    const op = this.apply({ deletes: ids }, { edits: [], deletedIds: ids })
    if (op === null) return
    this.d.notify(trashedText(going), { label: '되돌리기', run: () => this.untrash(op, ids) })
  }

  /** 되돌리기 of a delete: the undo of it while it is the last thing done, else the rows back by id. */
  private untrash(op: string, ids: number[]): void {
    if (this.undoStack.lastOp === op) return this.undo()
    this.d.store.applyBatch({ restores: ids.map((id) => this.d.store.realIdOf(id) ?? id) })
  }

  /** Whole rows are selected (by their row numbers, or all): Mod+- deletes only then, and is the browser's zoom else. */
  private wholeRows(): boolean {
    const { cols, sel } = this.d.view()
    const g = range(sel)
    return g.c1 === 0 && g.c2 >= cols.length - 1
  }

  /**
   * Rows r1..r2 dragged to before row `insertAt` (rows.length = the end). Only rows of the first row's parent move
   * (a row never leaves its parent), and only while the view is not sorted: the first goes after the nearest sibling
   * above the drop point (none: first), the others after it in order.
   */
  moveRows(r1: number, r2: number, insertAt: number): void {
    const { rows, sorted } = this.d.view()
    if (sorted || !rows[r1] || (insertAt >= r1 && insertAt <= r2 + 1)) return
    const parent = rows[r1].parentId
    const at: number[] = []
    for (let i = r1; i <= Math.min(r2, rows.length - 1); i++) if (rows[i].parentId === parent) at.push(i)
    const moving = new Set(at.map((i) => rows[i].id))
    const siblingAbove = (i: number, skipMoving: boolean): number | null => {
      for (let j = i - 1; j >= 0; j--) {
        if (rows[j].parentId === parent && !(skipMoving && moving.has(rows[j].id))) return rows[j].id
      }
      return null
    }
    const anchor = siblingAbove(insertAt, true)
    const moves: UndoMove[] = at.map((i, k) => ({ itemId: rows[i].id, before: siblingAbove(i, false), after: k === 0 ? anchor : rows[at[k - 1]].id }))
    if (moves.every((m) => m.before === m.after)) return
    this.apply({ moves: moves.map((m) => ({ itemId: m.itemId, afterId: m.after })) }, { edits: [], deletedIds: [], moves })
  }

  /** The grid's action shortcuts (copy and paste come as clipboard events); true when `e` was one. */
  runKey(e: KeyboardEvent): boolean {
    const bindings: [string | string[], () => void, (() => boolean)?][] = [
      [keymap.undo, () => this.undo()],
      [keymap.redo, () => this.redo()],
      [keymap.fillDown, () => this.fillDown()],
      [keymap.insertRow, () => this.insertRow()],
      // Ctrl+- is also how a page is zoomed out: from a cell it stays that, as Excel only deletes whole rows at once.
      [keymap.deleteRow, () => this.deleteRows(), () => this.wholeRows()],
      [keymap.clearCells, () => this.clear()],
    ]
    const hit = bindings.find(([keys, , when]) => matches(e, keys) && (!when || when()))
    hit?.[1]()
    return hit !== undefined
  }

  undo(): void {
    this.step(this.undoStack.undo(this.current))
  }

  redo(): void {
    this.step(this.undoStack.redo(this.current))
  }

  private step(r: UndoResult | null): void {
    if (!r) return
    const links = (r.batch.edits ?? []).filter((e) => isLinkKey(e.field))
    if (links.length) { // a link cells' group: back as one link request
      const op = `links:${++this.linkOps}`
      this.undoStack.tag(op)
      void this.sendLinks(links.map((e) => ({ itemId: e.itemId, column: e.field, text: String(e.value ?? '') })), op)
    } else {
      const op = isEmptyBatch(r.batch) ? null : this.d.store.applyBatch(r.batch)
      if (op !== null) this.undoStack.tag(op)
    }
    if (r.skipped) this.d.notify(skippedText(r.skipped))
  }
}
