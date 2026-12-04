import { PanelRightOpen } from 'lucide-react'
import { memo } from 'react'
import { AI_MARK, proposalText } from '../analysis/api'
import type { AnalysisMark, ItemDto } from '../api/types'
import type { ListRights } from '../permissions'
import { cellKey, type CellError, type CellKey } from '../sync/ListStore'
import { CHANGE_MARK } from '../baseline/changes'
import { CellContent, isEmpty, rawValue, type CellContext } from './cells'
import { rowTotal, type ItemCommentCounts } from './commentMarks'
import { ROW_NUM, type ColumnDef } from './columns'
import { contains } from './selection'
import type { SubRow } from './layout'
import type { GroupHeader } from './viewModel'

export interface RowProps {
  item: ItemDto
  r: number
  /** aria-rowindex: the drawn row (group headers count) + 2. */
  ariaRow: number
  top: number
  height: number
  width: number
  columns: ColumnDef[]
  colIdx: number[]
  frozenCount: number
  offsets: number[]
  lead: number
  selC1: number
  selC2: number
  /** The row is within the selection's rows. */
  rowSel: boolean
  curC: number
  pending: ReadonlyMap<CellKey, unknown>
  rejected: ReadonlyMap<CellKey, CellError>
  /** Cells 찾기 found, by item id and column key. */
  found: ReadonlySet<CellKey> | null
  /** 행 높이 맞춤: cells wrap, as many lines as the row's height gives them. */
  lines: 1 | 'fit'
  ctx: CellContext
  /** What the user may change: a cell they may not looks like a read-only column's. Without it, everything. */
  rights?: ListRights
  /** The code is a link to the item (Grid's codeLinks). */
  codeLink?: boolean
  /**
   * The row's open comment threads by field (ctx's counts are not read here): its own prop, so new counts redraw only
   * the rows whose entry changed.
   */
  comments: ItemCommentCounts | undefined
  /** The item's attachments (ctx's counts are not read here either): 첨부 redraws only on rows whose count changed. */
  attachments: number | undefined
  /** The item's open 영향확인 flags, likewise: the row number's mark and 영향. */
  impact: number | undefined
  /** The item's 현행 분석 mark, likewise: AI on the row number, a mark on each cell with a proposal. */
  ai: AnalysisMark | undefined
}

const COMMENT_COUNT = 'count:comments'
const ATTACHMENT_COUNT = 'count:attachments'
const IMPACT_COUNT = 'count:impact'

/**
 * Memoized: scrolling re-renders only the rows that come into view. The row header and frozen cells are sticky in the
 * row's flow; every other cell sits at its own offset, so nothing stands in for the columns not drawn.
 */
export const Row = memo(function Row(p: RowProps) {
  const rng = { r1: p.r, r2: p.r, c1: p.selC1, c2: p.selC2 }
  const open = rowTotal(p.comments)
  const changed = p.ctx.changes?.rows.get(p.item.id)
  const cell = (i: number) => {
    const col = p.columns[i]
    const frozen = i < p.frozenCount
    const style = { width: col.width, left: p.offsets[i] }
    if (col.key === ROW_NUM) {
      return (
        <div key={col.key} role="rowheader" data-rh={p.r} className={`gcell grn frozen${p.rowSel ? ' rsel' : ''}`} style={style}>
          <button type="button" tabIndex={-1} className="grnopen" title="상세 열기 (행 번호를 두 번 눌러도 열립니다)" aria-label="상세 열기">
            <PanelRightOpen size={14} aria-hidden />
          </button>
          {p.ai?.unreviewed && <span className="grnai" title={AI_MARK} aria-label={AI_MARK}>AI</span>}
          {!!p.impact && <span className="grnimp" title={`영향확인 필요 ${p.impact}건`} aria-label="영향확인 필요">!</span>}
          {open > 0 && <span className="grncmt" title={`열린 댓글 ${open}개`}>{open}</span>}
          {p.r + 1}
        </div>
      )
    }
    const c = i - p.lead
    const k = cellKey(p.item.id, col.key)
    const rej = p.rejected.get(k)
    const cls = ['gcell']
    const readOnly = col.readOnly || (p.rights !== undefined && !p.rights.cell(p.item, col.key))
    if (frozen) cls.push('frozen')
    if (readOnly) cls.push('ro')
    const need = p.ctx.need?.(p.item)
    if ((need ? need.has(col.key) : !readOnly && col.required) && isEmpty(rawValue(col, p.item))) cls.push('missing')
    if (p.selC1 >= 0 && contains(rng, p.r, c)) cls.push('insel')
    if (p.found?.has(k)) cls.push('found')
    if (c === p.curC) cls.push('cur')
    if (rej) cls.push('rejected')
    if (p.pending.has(k)) cls.push('pending')
    const cmt = p.comments?.[col.key] ?? 0
    if (cmt) cls.push('hascmt')
    const proposal = p.ai?.proposals[col.key]
    if (proposal !== undefined) cls.push('prop')
    if (changed?.keys.has(col.key)) cls.push('chg')
    if (changed && col.key === CHANGE_MARK) cls.push(`mk-${changed.mark.toLowerCase()}`)
    const content = col.key === COMMENT_COUNT ? (open || '')
      : col.key === ATTACHMENT_COUNT ? (p.attachments || '')
        : col.key === IMPACT_COUNT ? (p.impact || '')
          : col.kind === 'link' && p.pending.has(k) ? String(p.pending.get(k)) // the codes typed, until the answer
            : col.key === 'code' && p.item.id > 0 && p.codeLink
              ? <a className="gcode" href={`/items/${p.item.id}`} tabIndex={-1}>{p.item.code}</a>
              : <CellContent col={col} item={p.item} ctx={p.ctx} fit={p.lines === 1 ? col.width - 16 : undefined} />
    return (
      <div key={col.key} role="gridcell" aria-colindex={i + 1} aria-selected={c === p.curC || undefined} aria-readonly={readOnly || undefined}
        data-r={p.r} data-c={c} data-col={col.key} data-cmt={cmt || undefined}
        title={rej?.message ?? (proposal !== undefined ? `현행 분석 제안: ${proposalText(proposal)}` : cmt ? `열린 댓글 ${cmt}개` : (readOnly && p.rights?.why?.(p.item)) || undefined)}
        className={cls.join(' ')} style={style}>
        {p.lines === 'fit' ? <div className="gtx">{content}</div> : content}
      </div>
    )
  }
  return (
    <div role="row" aria-rowindex={p.ariaRow} className="grw" style={{ top: p.top, height: p.height, width: p.width }}>
      {p.colIdx.map(cell)}
    </div>
  )
})

/** A group header of a grouped view: not a cell, so selection, keys and find pass it by. */
export function GroupRow({ group, ariaRow, top, height, width, colCount }: {
  group: GroupHeader; ariaRow: number; top: number; height: number; width: number; colCount: number
}) {
  return (
    <div role="row" aria-rowindex={ariaRow} className="grw ggroup" data-group={group.key} style={{ top, height, width }}>
      <div role="gridcell" aria-colspan={colCount} className="ggcell">
        <span className="glabel">{group.label}</span>
        <span className="gcount">{group.count.toLocaleString('ko-KR')}건</span>
      </div>
    </div>
  )
}

/** A line under a row (a 화면's 명세 or 요청): its code opens it; not a cell, so selection, keys and find pass it by. */
export function SubLine({ sub, ariaRow, top, height, width, colCount, indent, onOpen }: {
  sub: SubRow; ariaRow: number; top: number; height: number; width: number; colCount: number
  /** The row number's width: the line starts under the code. */
  indent: number
  onOpen?: (id: number, type: string) => void
}) {
  return (
    <div role="row" aria-rowindex={ariaRow} className="grw gsub" data-sub={sub.id} style={{ top, height, width }}>
      <div role="gridcell" aria-colspan={colCount} className="gscell" style={{ paddingLeft: indent + 8 }}>
        <span className="gstag">{sub.tag}</span>
        <a className="gscode" href={`/items/${sub.id}`} onClick={(e) => {
          if (!onOpen || e.ctrlKey || e.metaKey || e.shiftKey) return
          e.preventDefault()
          onOpen(sub.id, sub.type)
        }}>{sub.code}</a>
        <span className="gsname">{sub.name || '(이름 없음)'}</span>
        {sub.status && <span className="gsmeta">{sub.status}</span>}
        {sub.who && <span className="gsmeta">{sub.who}</span>}
      </div>
    </div>
  )
}
