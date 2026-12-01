import { useState } from 'react'
import { Link } from 'react-router'
import { api, ApiError } from '../api/http'
import type { BatchResult } from '../api/types'
import type { BizItem } from '../biz/BizContext'
import { Dialog } from '../ui/Dialog'
import { ErrorNote } from '../ui/State'
import { screenHtmlApi, type PathedFile } from './api'
import { planScreens, titleOf, type PlannedScreen } from './bulk'

const errorText = (e: unknown) => (e instanceof ApiError ? e.message : '처리하지 못했습니다. 잠시 뒤 다시 해 보세요.')

interface Row extends PlannedScreen {
  on: boolean
}

type Done = { name: string; id: number | null; error: string | null }

/**
 * HTML로 화면 만들기: many HTML files, folders or zips at once, a new 화면 of each with the file as its first version. The
 * name comes from the page's title and can be changed before making them.
 */
export function BulkScreens({ projectId, choices, initialBiz, onClose }: {
  projectId: number
  /** The 업무 the user may add a 화면 in. */
  choices: BizItem[]
  initialBiz: number | null
  onClose: () => void
}) {
  const [rows, setRows] = useState<Row[]>([])
  const [biz, setBiz] = useState<number | null>(initialBiz !== null && choices.some((b) => b.id === initialBiz) ? initialBiz : choices[0]?.id ?? null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<Done[] | null>(null)

  const take = async (files: PathedFile[]) => {
    const plan = planScreens(files)
    const named = await Promise.all(plan.map(async (p) => {
      const title = p.page ? titleOf(await p.page.slice(0, 256 * 1024).text()) : null
      return { ...p, name: title ?? p.name, on: true }
    }))
    setRows((old) => [...old.filter((o) => !named.some((n) => n.key === o.key)), ...named])
    setError(named.length === 0 ? 'HTML 파일이 없습니다. .html 파일, 그것을 담은 폴더나 zip을 고르세요.' : null)
  }

  const pick = (folder: boolean) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.multiple = true
    if (folder) input.webkitdirectory = true
    else input.accept = '.html,.htm,.zip,.css,.js,.json,.svg,.png,.jpg,.jpeg,.gif,.webp,.woff,.woff2'
    input.onchange = () => void take([...(input.files ?? [])].map((file) => ({ file, path: file.webkitRelativePath || file.name })))
    input.click()
  }

  const chosen = rows.filter((r) => r.on && r.name.trim())
  const make = async () => {
    if (biz === null || chosen.length === 0) return
    setError(null)
    setBusy('화면을 만드는 중입니다.')
    let made: BatchResult
    try {
      made = await api.post<BatchResult>(`/api/projects/${projectId}/batch`, {
        creates: chosen.map((r) => ({ type: 'SCREEN', values: { name: r.name.trim(), biz } })),
      })
    } catch (e) {
      setBusy(null)
      setError(errorText(e))
      return
    }
    const out: Done[] = []
    for (let i = 0; i < chosen.length; i++) {
      const id = made.createdIds[i] ?? null
      const name = chosen[i].name.trim()
      if (id === null) {
        out.push({ name, id: null, error: made.rejected.find((r) => r.createIndex === i)?.message ?? '화면을 만들지 못했습니다.' })
        continue
      }
      setBusy(`HTML을 올리는 중입니다. ${i + 1}/${chosen.length}`)
      try {
        await screenHtmlApi.upload(id, chosen[i].files)
        out.push({ name, id, error: null })
      } catch (e) {
        out.push({ name, id, error: `화면은 만들었지만 HTML을 올리지 못했습니다. ${errorText(e)}` })
      }
    }
    setBusy(null)
    setDone(out)
  }

  if (done) {
    const ok = done.filter((d) => d.error === null).length
    return (
      <Dialog title="HTML로 화면 만들기" note={`화면 ${ok}개를 만들었습니다.`} onClose={onClose}>
        <ul className="bulklist">
          {done.map((d, i) => (
            <li key={i}>
              {d.id !== null ? <Link to={`/items/${d.id}`} onClick={onClose}>{d.name}</Link> : <span>{d.name}</span>}
              {d.error && <ErrorNote inline>{d.error}</ErrorNote>}
            </li>
          ))}
        </ul>
        <div className="mactions">
          <div className="grow" />
          <button type="button" className="btn primary" onClick={onClose}>닫기</button>
        </div>
      </Dialog>
    )
  }

  return (
    <Dialog title="HTML로 화면 만들기" size="wide" note="HTML 파일마다 화면이 하나씩 생깁니다. 폴더나 zip은 하나가 화면 하나입니다. 이름은 HTML의 제목에서 가져옵니다." onClose={onClose}>
      <div className="bulkbar">
        <button type="button" className="btn" disabled={busy !== null} onClick={() => pick(false)}>파일 고르기</button>
        <button type="button" className="btn" disabled={busy !== null} onClick={() => pick(true)}>폴더 고르기</button>
        <label className="bulkbiz">
          업무
          <select className="sel" value={biz ?? ''} disabled={busy !== null} onChange={(e) => setBiz(Number(e.target.value))}>
            {choices.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        </label>
      </div>
      {choices.length === 0 && <ErrorNote>화면을 만들 수 있는 업무가 없습니다.</ErrorNote>}
      {rows.length > 0 && (
        <table className="bulktable">
          <thead><tr><th scope="col" aria-label="만들기" /><th scope="col">화면 이름</th><th scope="col">파일</th></tr></thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={r.key}>
                <td><input type="checkbox" aria-label={`${r.name} 만들기`} checked={r.on} disabled={busy !== null}
                  onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, on: e.target.checked } : x)))} /></td>
                <td><input className="inp" aria-label={`${r.key} 화면 이름`} value={r.name} disabled={busy !== null}
                  onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} /></td>
                <td className="meta" title={r.files.map((f) => f.path).join('\n')}>{r.key} · {r.files.length}개</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {error && <ErrorNote>{error}</ErrorNote>}
      {busy && <p className="meta" role="status">{busy}</p>}
      <div className="mactions">
        <div className="grow" />
        <button type="button" className="btn" disabled={busy !== null} onClick={onClose}>취소</button>
        <button type="button" className="btn primary" disabled={busy !== null || biz === null || chosen.length === 0} onClick={() => void make()}>
          화면 {chosen.length}개 만들기
        </button>
      </div>
    </Dialog>
  )
}
