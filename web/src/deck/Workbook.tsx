import { useEffect, useMemo, useState, type CSSProperties } from 'react'
import { ApiError } from '../api/http'
import { ErrorNote, Loading } from '../ui/State'
import { Tablist, tab } from '../ui/Tablist'
import { deckApi, type DeckView, type SheetCell, type SheetGrid } from './api'
import { column, laySheet, looksNumeric } from './sheet'

const FIRST_ROWS = 300
const MORE_ROWS = 1000

/**
 * An Excel 기획서's sheet as Excel shows it: column letters and row numbers, merged cells, widths and looks. The cell
 * picked shows its whole value, formula and note above the grid; the sheets are tabs below it.
 */
export function Workbook({ deck, at, go }: { deck: DeckView; at: number; go: (no: number) => void }) {
  const sheet = deck.sheets[at - 1]
  const key = `${deck.id}:${deck.shown}:${sheet?.no}`
  const [loaded, setLoaded] = useState<{ key: string; grid?: SheetGrid; error?: string } | null>(null)
  const [picked, setPicked] = useState<{ r: number; c: number } | null>(null)
  const [upTo, setUpTo] = useState(FIRST_ROWS)
  const [showHidden, setShowHidden] = useState(false)

  useEffect(() => {
    if (!sheet) return
    let live = true
    setPicked(null)
    setUpTo(FIRST_ROWS)
    deckApi.sheet(deck.id, deck.shown, sheet.no).then(
      (grid) => live && setLoaded({ key, grid }),
      (e) => live && setLoaded({ key, error: e instanceof ApiError ? e.message : '시트를 불러오지 못했습니다. 잠시 뒤 다시 해 보세요.' }),
    )
    return () => {
      live = false
    }
  }, [deck.id, deck.shown, sheet, key])

  const grid = loaded?.key === key ? loaded.grid : undefined
  const laid = useMemo(() => (grid && sheet ? laySheet(grid, sheet.rows, sheet.cols, upTo, showHidden) : null), [grid, sheet, upTo, showHidden])
  const pickedCell = useMemo(() => (grid && picked ? grid.cells.find((x) => x.r === picked.r && x.c === picked.c) : undefined), [grid, picked])

  if (!sheet) return <p className="deckempty">시트가 없습니다.</p>
  const hasHidden = !!grid && (grid.hiddenRows.length > 0 || grid.hiddenCols.length > 0)

  return (
    <div className="sheetview">
      <div className="sheetbar" aria-live="polite">
        <span className="sheetaddr">{picked ? `${column(picked.c)}${picked.r + 1}` : ''}</span>
        <span className="sheetvalue">{pickedCell?.f ? `=${pickedCell.f}` : (pickedCell?.v ?? '')}</span>
        {pickedCell?.f && <span className="meta">값 {pickedCell.v}</span>}
        {pickedCell?.n && <span className="sheetnote">메모 {pickedCell.n}</span>}
        <span className="grow" />
        {hasHidden && (
          <label className="meta sheethidden">
            <input type="checkbox" checked={showHidden} onChange={(e) => setShowHidden(e.target.checked)} /> 숨긴 행과 열도 보기
          </label>
        )}
      </div>
      {sheet.truncated && <p className="meta">시트가 커서 {sheet.rows.toLocaleString()}행, {column(sheet.cols - 1)}열까지만 보입니다. 나머지는 원본에서 봅니다.</p>}
      <div className="sheetwrap">
        {loaded?.key === key && loaded.error ? <ErrorNote>{loaded.error}</ErrorNote> : !grid || !laid ? <Loading /> : sheet.rows === 0 ? (
          <p className="deckempty">빈 시트입니다.</p>
        ) : (
          <table className="sheetgrid" aria-label={`${sheet.name} 시트`}>
            <colgroup>
              <col style={{ width: 44 }} />
              {laid.cols.map((c) => <col key={c} style={{ width: grid.widths[c] ?? 64 }} />)}
            </colgroup>
            <thead>
              <tr>
                <th className="corner" />
                {laid.cols.map((c) => <th key={c} scope="col">{column(c)}</th>)}
              </tr>
            </thead>
            <tbody>
              {laid.rows.map(({ r, cells }) => (
                <tr key={r}>
                  <th scope="row">{r + 1}</th>
                  {cells.map(({ c, cell, rowSpan, colSpan }) => (
                    <td key={c} rowSpan={rowSpan > 1 ? rowSpan : undefined} colSpan={colSpan > 1 ? colSpan : undefined}
                      className={[cell?.n ? 'hasnote' : '', picked?.r === r && picked.c === c ? 'picked' : ''].join(' ').trim() || undefined}
                      style={look(grid, cell)} title={cell?.v || undefined} onClick={() => setPicked({ r, c })}>
                      {cell?.v}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {grid && sheet.rows > upTo && (
          <button type="button" className="btn ghost sm sheetmore" onClick={() => setUpTo((n) => n + MORE_ROWS)}>
            아래 {Math.min(MORE_ROWS, sheet.rows - upTo).toLocaleString()}행 더 보기
          </button>
        )}
      </div>
      <Tablist label="시트" className="sheettabs">
        {deck.sheets.map((s) => (
          <button key={s.no} type="button" {...tab(s.no === at)} className={s.hidden ? 'hidden' : undefined}
            title={s.hidden ? '숨긴 시트' : undefined} onClick={() => go(s.no)}>
            {s.name}
          </button>
        ))}
      </Tablist>
    </div>
  )
}

function look(grid: SheetGrid, cell: SheetCell | undefined): CSSProperties | undefined {
  if (!cell) return undefined
  const s = grid.styles[cell.s]
  const align = s?.align ?? (looksNumeric(cell.v) ? 'right' : undefined)
  if (!s && !align) return undefined
  return {
    fontWeight: s?.bold ? 600 : undefined,
    fontStyle: s?.italic ? 'italic' : undefined,
    color: s?.color ?? undefined,
    background: s?.fill ?? undefined,
    textAlign: align,
    whiteSpace: s?.wrap ? 'pre-wrap' : undefined,
  }
}
