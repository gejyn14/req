import { Link } from 'react-router'
import { platform } from '../../platform'
import type { ImportResult, PreviewRow } from './api'
import { ACTION_LABELS, linkCounts } from './model'

const num = (n: number) => n.toLocaleString('ko-KR')

/** As the server names it (ImportErrors.fileName): the upload's name with 오류 행. */
const errorsName = (uploaded: string) => `${uploaded.replace(/\.xlsx$/i, '') || '가져오기'} 오류 행.xlsx`

/** 반영: what was written, the rows left out with why, and the way back to the list. */
export function ResultStep({ result, fileName, typeCode, typeLabel, labels, place, onAgain }: {
  result: ImportResult
  /** The uploaded file's name, which the rows left out are named after. */
  fileName: string
  typeCode: string
  typeLabel: string
  labels: ReadonlyMap<string, string>
  /** "3행", or with the sheet's name when the import read several. */
  place: (row: PreviewRow) => string
  onAgain: () => void
}) {
  const s = result.summary
  return (
    <div className="istep">
      <p className="notice" role="status" aria-label="반영 결과">
        {num(s.create)}건 추가 · {num(s.update)}건 갱신 · {num(s.skip)}건 건너뜀 · 오류 {num(s.error)}건
        {(s.linksAdded || s.linksRemoved) ? ` · ${linkCounts(s.linksAdded ?? 0, s.linksRemoved ?? 0, ' · ')}` : ''}
      </p>
      <p className="meta">
        바뀐 내용은 각 항목의 이력에서 볼 수 있습니다. 가져오기는 한 번에 되돌릴 수 없습니다. 잘못 들어간 행은 목록에서 고치거나 삭제하세요.
      </p>
      {result.errors.length > 0 && (
        <table className="tbl" aria-label="반영하지 않은 행">
          <thead><tr><th>위치</th><th>처리</th><th>코드</th><th>이유</th></tr></thead>
          <tbody>
            {result.errors.slice(0, 200).map((r) => (
              <tr key={`${r.sheet}:${r.rowNum}`}>
                <td className="nowrap meta">{place(r)}</td>
                <td>{ACTION_LABELS[r.action]}</td>
                <td className="mono">{r.code ?? ''}</td>
                <td>{r.errors.map((e) => (e.target ? `${labels.get(e.target) ?? e.target}: ${e.message}` : e.message)).join(' · ')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {result.errors.length > 200 && <p className="meta">처음 200행만 보입니다.</p>}
      <div className="iactions">
        {result.errorFile && (
          <button type="button" className="btn" onClick={() => platform.download(`/api/imports/${result.errorFile}/file`, errorsName(fileName))}>
            오류 행만 엑셀로 받기
          </button>
        )}
        <button type="button" className="btn" onClick={onAgain}>다른 파일 가져오기</button>
        <Link className="btn primary" to={`/lists/${typeCode}`}>{typeLabel} 목록으로</Link>
      </div>
    </div>
  )
}
