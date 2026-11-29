import { useState } from 'react'
import { DropZone } from '../../attachments/DropZone'
import { dragsFiles, filesOf } from '../../attachments/files'
import { josa } from '../../josa'
import { ErrorNote } from '../../ui/State'

const XLSX = '.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

/** 파일: drop, paste or pick an .xlsx; it goes up as soon as it is chosen. */
export function FileStep({ busy, onUpload }: { busy: boolean; onUpload: (file: File) => void }) {
  const [over, setOver] = useState(false)
  const [refused, setRefused] = useState<string | null>(null)
  const take = (files: File[]) => {
    const file = files[0]
    if (!file || busy) return
    if (!/\.xlsx$/i.test(file.name)) {
      setRefused(`${file.name}${josa(file.name, '은/는')} 엑셀 통합 문서(.xlsx)가 아닙니다. .xlsx 파일을 고르세요.`)
      return
    }
    setRefused(null)
    onUpload(file)
  }
  return (
    <div className="istep"
      onPaste={(e) => {
        const list = filesOf(e.clipboardData)
        if (!list.length) return
        e.preventDefault()
        take(list)
      }}
      onDragOver={(e) => {
        if (!dragsFiles(e.dataTransfer)) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'copy'
        setOver(true)
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false)
      }}
      onDrop={(e) => {
        setOver(false)
        const list = filesOf(e.dataTransfer, false)
        if (!list.length) return
        e.preventDefault()
        take(list)
      }}>
      <DropZone over={over} onFiles={take} label="엑셀 파일" accept={XLSX} one disabled={busy} />
      {busy && <p className="meta" role="status">올리는 중…</p>}
      {refused && <ErrorNote>{refused}</ErrorNote>}
      <p className="meta">엑셀 통합 문서(.xlsx)만 읽습니다. 한 번에 50,000행까지 가져올 수 있습니다. 고르면 바로 올라갑니다.</p>
    </div>
  )
}
