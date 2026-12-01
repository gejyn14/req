import { useEffect, useState } from 'react'
import { ApiError } from '../api/http'
import { Dialog } from '../ui/Dialog'
import { ErrorNote, Loading } from '../ui/State'
import { screenDiffApi, type ScreenDiff, type ScreenHtmlVersion } from './api'

const errorText = (e: unknown) => (e instanceof ApiError ? e.message : '비교하지 못했습니다. 잠시 뒤 다시 해 보세요.')

/** 판 비교: one page's lines changed between two versions, the newer one's against the one before it at first. */
export function VersionDiff({ itemId, versions, to: initialTo, onClose }: {
  itemId: number
  /** Newest first. */
  versions: ScreenHtmlVersion[]
  to: number
  onClose: () => void
}) {
  const older = versions.find((v) => v.version < initialTo)
  const [from, setFrom] = useState(older?.version ?? versions[versions.length - 1].version)
  const [to, setTo] = useState(initialTo)
  const toVersion = versions.find((v) => v.version === to)
  const fromVersion = versions.find((v) => v.version === from)
  const pages = [...new Set([...(toVersion?.pages ?? []), ...(fromVersion?.pages ?? [])])].sort()
  const [path, setPath] = useState(toVersion?.entry ?? pages[0] ?? '')
  const [diff, setDiff] = useState<ScreenDiff | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    setDiff(null)
    setError(null)
    screenDiffApi.diff(itemId, from, to, path).then((d) => live && setDiff(d), (e: unknown) => live && setError(errorText(e)))
    return () => {
      live = false
    }
  }, [itemId, from, to, path])

  const pick = (label: string, value: number, set: (v: number) => void) => (
    <select className="sel" aria-label={label} value={value} onChange={(e) => set(Number(e.target.value))}>
      {versions.map((v) => <option key={v.version} value={v.version}>판 {v.version} · {v.uploadedBy}</option>)}
    </select>
  )

  return (
    <Dialog title="판 비교" size="wide" lightDismiss onClose={onClose}>
      <div className="vdiffbar">
        {pick('이전 판', from, setFrom)}
        <span aria-hidden>→</span>
        {pick('새 판', to, setTo)}
        <select className="sel" aria-label="페이지" value={path} onChange={(e) => setPath(e.target.value)}>
          {pages.map((p) => <option key={p} value={p}>{p}</option>)}
        </select>
        {diff && <span className="meta">줄 {diff.added}개 추가 · {diff.removed}개 삭제</span>}
      </div>
      {error ? <ErrorNote>{error}</ErrorNote> : !diff ? <Loading /> : diff.hunks.length === 0 ? (
        <p className="meta">{from === to ? '같은 판입니다.' : '두 판의 이 페이지는 같습니다.'}</p>
      ) : (
        <div className="vdiff" role="table" aria-label={`판 ${diff.from}과 판 ${diff.to}의 ${diff.path} 차이`}>
          {diff.fromMissing && <p className="meta">판 {diff.from}에는 이 페이지가 없습니다.</p>}
          {diff.toMissing && <p className="meta">판 {diff.to}에는 이 페이지가 없습니다.</p>}
          {diff.hunks.map((h, i) => (
            <div key={i} className="vhunk" role="rowgroup">
              <div className="vhead" role="row"><span role="cell">{h.fromStart}–{h.fromStart + Math.max(0, h.fromCount - 1)}줄 → {h.toStart}–{h.toStart + Math.max(0, h.toCount - 1)}줄</span></div>
              {h.lines.map((l, j) => (
                <div key={j} className={`vline${l.k === '+' ? ' add' : l.k === '-' ? ' del' : ''}`} role="row">
                  <span className="vno" role="cell">{l.a || ''}</span>
                  <span className="vno" role="cell">{l.b || ''}</span>
                  <span className="vmark" role="cell" aria-label={l.k === '+' ? '추가' : l.k === '-' ? '삭제' : undefined}>{l.k === ' ' ? '' : l.k}</span>
                  <code role="cell">{l.t}</code>
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
    </Dialog>
  )
}
