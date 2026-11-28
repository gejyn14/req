import { ErrorNote } from '../../ui/State'
import type { ImportRequest, SheetInfo } from './api'
import { columnLetter } from './model'

interface Props {
  sheets: readonly SheetInfo[]
  request: ImportRequest
  onChange: (r: ImportRequest) => void
  onBack: () => void
  onNext: () => void
}

const toInt = (v: string, min: number) => Math.max(min, Math.trunc(Number(v)) || 0)

/**
 * 시트·머리글: which sheet (or every sheet), the header row (0: none) and the first data row, over the sheet's first
 * 20 rows. A merged or two-row header is read by naming the row whose cells name the columns, and the first row below it.
 */
export function SheetStep({ sheets, request: r, onChange, onBack, onNext }: Props) {
  const shown = sheets.find((s) => s.index === Math.max(r.sheet, 0)) ?? sheets[0]
  const valid = r.headerRow >= 0 && r.dataStartRow >= 1 && r.dataStartRow > r.headerRow
  return (
    <div className="istep">
      <div className="inline-form">
        <label className="field">
          <span>시트</span>
          <select className="sel" value={r.sheet} onChange={(e) => onChange({ ...r, sheet: Number(e.target.value) })}>
            {sheets.map((s) => <option key={s.index} value={s.index}>{s.name} ({s.rowCount.toLocaleString('ko-KR')}행)</option>)}
            {sheets.length > 1 && <option value={-1}>모든 시트</option>}
          </select>
        </label>
        <label className="field">
          <span>머리글 행</span>
          <input className="inp" type="number" min={0} value={r.headerRow}
            onChange={(e) => {
              const headerRow = toInt(e.target.value, 0)
              onChange({ ...r, headerRow, dataStartRow: headerRow + 1 }) // F38: the data starts below the header unless set apart
            }} />
        </label>
        <label className="field">
          <span>데이터 시작 행</span>
          <input className="inp" type="number" min={1} value={r.dataStartRow}
            onChange={(e) => onChange({ ...r, dataStartRow: toInt(e.target.value, 1) })} />
        </label>
      </div>
      <p className="meta">머리글 행 0은 머리글이 없다는 뜻입니다. 머리글이 여러 줄이면 열 이름이 있는 줄을 고르세요.</p>
      {!valid && <ErrorNote>데이터 시작 행은 머리글 행보다 아래여야 합니다.</ErrorNote>}
      {shown && shown.sample.length === 0 && <p className="meta">이 시트는 비어 있습니다.</p>}
      {shown && shown.sample.length > 0 && (
        <div className="isample">
          <table className="tbl" aria-label="시트 내용">
            <thead>
              <tr><th aria-label="행" />{Array.from({ length: shown.colCount }, (_, c) => <th key={c} className="mono">{columnLetter(c)}</th>)}</tr>
            </thead>
            <tbody>
              {shown.sample.map((cells, i) => {
                const rowNum = i + 1
                const kind = rowNum === r.headerRow ? 'ihead' : rowNum >= r.dataStartRow ? 'idata' : 'iabove'
                return (
                  <tr key={rowNum} className={kind}>
                    <th className="mono meta">{rowNum}</th>
                    {Array.from({ length: shown.colCount }, (_, c) => <td key={c}>{cells[c] ?? ''}</td>)}
                  </tr>
                )
              })}
            </tbody>
          </table>
          {shown.rowCount > shown.sample.length && <p className="meta">처음 {shown.sample.length}행만 보입니다.</p>}
        </div>
      )}
      <div className="iactions">
        <button type="button" className="btn" onClick={onBack}>이전</button>
        <button type="button" className="btn primary" disabled={!valid} onClick={onNext}>다음</button>
      </div>
    </div>
  )
}
