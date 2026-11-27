import { useVirtualizer } from '@tanstack/react-virtual'
import { useMemo, useRef, useState } from 'react'
import type { ImportPreview, PreviewRow, SheetInfo } from './api'
import { ACTION_LABELS, changeLines, linkCounts, orderRows, rowPlace, type PreviewFilter } from './model'

/** One line per row (app.css keeps it so): only the rows in view are drawn, so 50,000 rows preview at once. */
const ROW_HEIGHT = 34

const FILTERS: { value: PreviewFilter; label: string; count: (s: ImportPreview['summary']) => number }[] = [
  { value: 'ALL', label: '전체', count: (s) => s.create + s.update + s.skip + s.error },
  { value: 'ERROR', label: ACTION_LABELS.ERROR, count: (s) => s.error },
  { value: 'CREATE', label: ACTION_LABELS.CREATE, count: (s) => s.create },
  { value: 'UPDATE', label: ACTION_LABELS.UPDATE, count: (s) => s.update },
  { value: 'SKIP', label: ACTION_LABELS.SKIP, count: (s) => s.skip },
]

const num = (n: number) => n.toLocaleString('ko-KR')

/** What the row does: its changes, its errors by target, or why it is skipped. */
function detail(row: PreviewRow, labels: ReadonlyMap<string, string>): string {
  if (row.action === 'ERROR') {
    return row.errors.map((e) => (e.target ? `${labels.get(e.target) ?? e.target}: ${e.message}` : e.message)).join(' · ')
  }
  return changeLines(row, labels).join(' · ')
}

interface Props {
  preview: ImportPreview
  sheets: readonly SheetInfo[]
  /** The import reads every sheet: rows are named by sheet too. */
  multiSheet: boolean
  /** Target to its label. */
  labels: ReadonlyMap<string, string>
  busy: boolean
  onBack: () => void
  onCommit: () => void
}

/** 미리보기: what each row would do, error rows first, filtered by action; nothing is written until 반영. */
export function PreviewStep({ preview, sheets, multiSheet, labels, busy, onBack, onCommit }: Props) {
  const [filter, setFilter] = useState<PreviewFilter>('ALL')
  const rows = useMemo(() => orderRows(preview.rows, filter), [preview.rows, filter])
  const s = preview.summary

  const scrollRef = useRef<HTMLDivElement>(null)
  const rowV = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 10,
    initialRect: { width: 0, height: 600 },
  })
  const drawn = rowV.getVirtualItems()
  const total = rowV.getTotalSize()
  const top = drawn[0]?.start ?? 0
  const bottom = drawn.length ? total - drawn[drawn.length - 1].end : 0

  return (
    <div className="istep ipreviewstep">
      <fieldset className="ifilter">
        <legend className="sr">보기</legend>
        {FILTERS.map((f) => (
          <label key={f.value} className={`ichip if-${f.value.toLowerCase()}`}>
            <input type="radio" name="ifilter" value={f.value} checked={filter === f.value} onChange={() => setFilter(f.value)} />
            <span>{f.label} {num(f.count(s))}</span>
          </label>
        ))}
      </fieldset>
      {s.error > 0 && <p className="meta">오류 행은 반영하지 않고, 나머지 행만 반영합니다.</p>}
      {(s.linksAdded || s.linksRemoved) ? (
        <p className="meta">{linkCounts(s.linksAdded ?? 0, s.linksRemoved ?? 0, ' · ')} (빈 연결 칸은 그대로 둡니다)</p>
      ) : null}
      {preview.notListed > 0 && (filter === 'ALL' || filter === 'SKIP') && (
        <p className="meta">목록에 없는 행 {num(preview.notListed)}개 건너뜀 (화면ID가 목록의 화면이 아닌 행)</p>
      )}
      <div ref={scrollRef} className="ipreview">
        <table className="tbl" aria-label="미리보기" aria-rowcount={rows.length + 1}>
          <thead>
            <tr><th>위치</th><th>처리</th><th>코드</th><th>내용</th></tr>
          </thead>
          <tbody>
            {top > 0 && <tr className="spacer" aria-hidden style={{ height: top }} />}
            {drawn.map(({ index }) => {
              const row = rows[index]
              const text = detail(row, labels)
              return (
                <tr key={`${row.sheet}:${row.rowNum}`} className={`ia-${row.action.toLowerCase()}`} style={{ height: ROW_HEIGHT }}
                  aria-rowindex={index + 2}>
                  <td className="nowrap meta">{rowPlace(row, sheets, multiSheet)}</td>
                  <td className="nowrap"><span className="iaction">{ACTION_LABELS[row.action]}</span></td>
                  <td className="mono nowrap">{row.code ?? ''}</td>
                  <td className="idetail" title={text || row.note || undefined}>
                    {text && <span>{text}</span>}
                    {row.note && <span className="meta">{row.note}</span>}
                  </td>
                </tr>
              )
            })}
            {bottom > 0 && <tr className="spacer" aria-hidden style={{ height: bottom }} />}
          </tbody>
        </table>
      </div>
      <div className="iactions">
        <button type="button" className="btn" disabled={busy} onClick={onBack}>이전</button>
        <button type="button" className="btn primary" disabled={busy || s.create + s.update === 0} onClick={onCommit}>
          {busy ? '반영하는 중…' : '반영'}
        </button>
      </div>
    </div>
  )
}
