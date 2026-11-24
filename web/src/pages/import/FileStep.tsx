import { useState, type FormEvent } from 'react'

/** 파일: pick an .xlsx and upload it. */
export function FileStep({ busy, onUpload }: { busy: boolean; onUpload: (file: File) => void }) {
  const [file, setFile] = useState<File | null>(null)
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (file) onUpload(file)
  }
  return (
    <form className="istep" onSubmit={submit}>
      <label className="field">
        <span>엑셀 파일</span>
        <input type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
      </label>
      <p className="meta">엑셀 통합 문서(.xlsx)만 읽습니다. 한 번에 50,000행까지 가져올 수 있습니다.</p>
      <div className="iactions">
        <button type="submit" className="btn primary" disabled={!file || busy}>{busy ? '올리는 중…' : '올리기'}</button>
      </div>
    </form>
  )
}
