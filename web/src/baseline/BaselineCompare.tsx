import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router'
import { api, ApiError } from '../api/http'
import type { ResolvedLink } from '../api/links'
import type { ItemDto } from '../api/types'
import { cellText, type CellContext } from '../grid/cells'
import { buildColumns, originLabel, ROW_NUM, type ColumnDef } from '../grid/columns'
import type { Meta } from '../meta'
import { usePanelCells } from '../panels/usePanelCells'
import { RichBody } from '../richtext/RichBody'
import { docOf, textOf } from '../richtext/value'
import { seoulText } from '../time'
import { baselineDiffPath, baselineDocumentPage, type BaselineDiff, type BaselineView, type BlockEdit, type DocBlock, type DocumentDiff } from './api'
import { BLOCK_KIND_LABELS, MARK_LABELS } from './changes'
import { frozenContext } from './FrozenStore'
import './baseline.css'

/** One line of a comparison: a cell of the item, with the column that draws it on each side. */
export interface CompareRow {
  /** The cell address BaselineDiff.changed names (구분 compares `origin`). */
  key: string
  label: string
  column: ColumnDef
  changed: boolean
}

const PICTURE_GONE = '삭제된 그림'
const NO_LINKS: ResolvedLink[] = []
const STATE_NOTE: Record<BaselineDiff['state'], string> = {
  SAME: '기준선과 같습니다.',
  CHANGED: '',
  ADDED_SINCE: '기준선 이후 추가',
  REMOVED_SINCE: '기준선 이후 삭제',
}

const changeKey = (c: ColumnDef) => (c.key === 'originLabel' ? 'origin' : c.key)

/** The most block edits drawn at once: a document rewritten through shows these and how many more. */
const MAX_EDITS = 200

/** A baseline as a picker offers it: its name, 단계 and when it was taken. */
export const baselineOption = (b: BaselineView) => `${b.name} · ${b.stage.name} · ${seoulText(b.createdAt)}`

const documentChanged = (d: DocumentDiff | null) => !!d && (d.blocks.length > 0 || d.drawingChanged || d.before !== d.after)

function stateNote(diff: BaselineDiff): string {
  if (diff.state !== 'CHANGED') return STATE_NOTE[diff.state]
  const doc = documentChanged(diff.document)
  if (diff.changed.length === 0) return doc ? '기준선 이후 문서가 바뀌었습니다.' : STATE_NOTE.SAME
  return `기준선 이후 ${diff.changed.length}개 값${doc ? '과 문서가' : '이'} 바뀌었습니다.`
}

/**
 * The cells to compare: each one the baseline's template gave the item (labelled as it was then), then a field added
 * since that now holds a different value, labelled as it is now.
 */
export function compareRows(diff: BaselineDiff, meta: Meta, liveColumns: ColumnDef[] | null): CompareRow[] {
  const shown = diff.before ?? diff.after
  if (!shown) return []
  const cells = (cols: ColumnDef[]) => cols.filter((c) => (c.kind === 'core' || c.kind === 'field') && c.key !== ROW_NUM)
  const frozen = diff.template ? cells(buildColumns(meta, diff.template, shown.type, shown.bizId)) : []
  const changed = new Set(diff.changed)
  const rows: CompareRow[] = frozen.map((c) => ({ key: changeKey(c), label: c.label, column: c, changed: changed.has(changeKey(c)) }))
  const known = new Set(rows.map((r) => r.key))
  for (const c of cells(liveColumns ?? [])) {
    if (!known.has(c.key) && changed.has(c.key)) rows.push({ key: c.key, label: c.label, column: c, changed: true })
  }
  return rows
}

function Cell({ row, item, ctx, side }: { row: CompareRow; item: ItemDto | null; ctx: CellContext; side: string }) {
  if (!item) return <td className="bempty" />
  const col = row.column
  if (col.fieldType === 'RICH_TEXT' && col.kind === 'field') {
    const v = item.fields?.[col.key.slice('fields.'.length)]
    const doc = docOf(v)
    return (
      <td>
        {doc ? <RichBody doc={doc} text={textOf(v)} label={`${row.label} (${side})`} editable={false} pictureGone={PICTURE_GONE} />
          : textOf(v)}
      </td>
    )
  }
  if (col.key === 'originLabel') return <td>{originLabel(ctx.kind, item.origin, 0)}</td>
  return <td>{cellText(col, item, ctx)}</td>
}

export interface BaselineCompareViewProps {
  diff: BaselineDiff
  meta: Meta
  /** What draws the current side: the item's columns as its 업무 sees them now (null: not loaded or none) and live names. */
  live: { columns: ColumnDef[] | null; ctx: CellContext }
}

/** The item as of a baseline beside the item now, cell by cell, the changed cells marked. */
export function BaselineCompareView({ diff, meta, live }: BaselineCompareViewProps) {
  const shown = diff.before ?? diff.after
  const kind = meta.itemTypes.find((t) => t.code === shown?.type)?.kind ?? 'DELIVERABLE'
  const frozen = useMemo(() => frozenContext(meta, kind, { names: diff.names, links: NO_LINKS, refs: diff.refs }), [meta, kind, diff])
  const rows = useMemo(() => compareRows(diff, meta, live.columns), [diff, meta, live.columns])
  const note = stateNote(diff)
  return (
    <div className={`bcompare ${diff.state.toLowerCase()}`}>
      <p className="bstate" role="status">
        {diff.state === 'ADDED_SINCE' && <span className="pill new">{note}</span>}
        {diff.state === 'REMOVED_SINCE' && <span className="pill gone">{note}</span>}
        {(diff.state === 'SAME' || diff.state === 'CHANGED') && note}
      </p>
      <table className="tbl bdiff" aria-label="기준선 비교">
        <thead>
          <tr><th>항목</th><th>기준선 · {diff.baseline.name}</th><th>현재</th></tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key} className={r.changed ? 'chg' : undefined} aria-label={r.label}>
              <th scope="row">{r.label}{r.changed && <span className="pill chg">변경</span>}</th>
              <Cell row={r} item={diff.before} ctx={frozen} side="기준선" />
              <Cell row={r} item={diff.after} ctx={live.ctx} side="현재" />
            </tr>
          ))}
        </tbody>
      </table>
      {diff.document && shown && <DocumentCompare doc={diff.document} baselineId={diff.baseline.id} itemId={shown.id} />}
    </div>
  )
}

const blockLabel = (b: DocBlock) => (b.kind === 'HEADING' ? `${BLOCK_KIND_LABELS.HEADING} ${b.level}` : BLOCK_KIND_LABELS[b.kind])
/** Blocks whose text says nothing a reader can use (a picture's address, a 화면's id): their kind alone. */
const TEXTLESS = new Set(['IMAGE', 'IO', 'DRAWING', 'RULE'])
const blockText = (b: DocBlock | null) => (b && !TEXTLESS.has(b.kind) ? b.text : '')

function Edit({ e }: { e: BlockEdit }) {
  const at = e.after ?? e.before!
  const pill = e.change === 'ADDED' ? 'new' : e.change === 'REMOVED' ? 'gone' : 'chg'
  return (
    <li className={e.change.toLowerCase()}>
      <span className={`pill ${pill}`}>{MARK_LABELS[e.change]}</span>
      <span className="bkind">{blockLabel(at)}</span>
      <span className="btexts">
        {e.before && blockText(e.before) && <del>{blockText(e.before)}</del>}
        {e.after && blockText(e.after) && <ins>{blockText(e.after)}</ins>}
      </span>
    </li>
  )
}

/** The item's document against the baseline's, block by block (a paragraph, a heading, a table row…), and its drawing. */
function DocumentCompare({ doc, baselineId, itemId }: { doc: DocumentDiff; baselineId: number; itemId: number }) {
  const same = doc.before && doc.after && doc.blocks.length === 0 && !doc.drawingChanged
  return (
    <section className="bdoc" aria-label="문서 비교">
      <h4>문서</h4>
      {!doc.before && <p className="meta">기준선에는 문서가 없었습니다.</p>}
      {!doc.after && <p className="meta">지금은 문서가 없습니다.</p>}
      {same && <p className="meta">문서는 기준선과 같습니다.</p>}
      {doc.drawingChanged && <p><span className="pill chg">그림이 바뀌었습니다.</span></p>}
      {doc.blocks.length > 0 && (
        <ol className="bblocks">
          {doc.blocks.slice(0, MAX_EDITS).map((e, i) => <Edit key={i} e={e} />)}
        </ol>
      )}
      {doc.blocks.length > MAX_EDITS && <p className="meta">외 {(doc.blocks.length - MAX_EDITS).toLocaleString('ko-KR')}곳이 더 바뀌었습니다.</p>}
      {doc.before && <Link to={baselineDocumentPage(baselineId, itemId)}>기준선 문서 보기</Link>}
    </section>
  )
}

export interface BaselineCompareProps {
  itemId: number
  projectId: number
  meta: Meta
  /** The project's baselines, newest first (never empty: the tab shows only when there is one). */
  baselines: BaselineView[]
}

/** 기준선 비교: the item against the newest baseline, or another one picked. */
export function BaselineCompare({ itemId, projectId, meta, baselines }: BaselineCompareProps) {
  const [picked, setPicked] = useState(baselines[0]?.id)
  const baselineId = baselines.some((b) => b.id === picked) ? picked : baselines[0]?.id
  const [diff, setDiff] = useState<BaselineDiff | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    if (baselineId === undefined) return
    let live = true
    setError('')
    api.get<BaselineDiff>(baselineDiffPath(itemId, baselineId)).then(
      (d) => live && setDiff(d),
      (e) => live && setError(e instanceof ApiError ? e.message : '기준선과 비교하지 못했습니다.'),
    )
    return () => {
      live = false
    }
  }, [itemId, baselineId])
  const current = diff && diff.baseline.id === baselineId && (diff.before ?? diff.after)?.id === itemId ? diff : null
  const live = usePanelCells(meta, projectId, current?.after ?? undefined, NO_LINKS, 0)

  return (
    <div className="bcomparetab">
      <label className="field inline">
        <span>기준선</span>
        <select className="inp" aria-label="비교할 기준선" value={baselineId} onChange={(e) => setPicked(Number(e.target.value))}>
          {baselines.map((b) => <option key={b.id} value={b.id}>{baselineOption(b)}</option>)}
        </select>
      </label>
      {error && <p className="error" role="alert">{error}</p>}
      {!error && !current && <p className="meta">불러오는 중…</p>}
      {current && live.ctx && <BaselineCompareView diff={current} meta={meta} live={{ columns: live.columns, ctx: live.ctx }} />}
    </div>
  )
}
