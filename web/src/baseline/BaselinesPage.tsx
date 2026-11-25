import { useCallback, useEffect, useId, useState, type FormEvent } from 'react'
import { createPortal } from 'react-dom'
import { Link } from 'react-router'
import { api, ApiError } from '../api/http'
import { useAuth } from '../auth/AuthContext'
import { useBiz } from '../biz/BizContext'
import { loadMeta, type Meta } from '../meta'
import { seoulText } from '../time'
import { baselinesPath, FIRST_BASELINE_NAME, type BaselineView } from './api'
import './baseline.css'

const errorText = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback)

/**
 * /baselines — the project's baselines, newest first, each list of each opening as it was. ADMIN takes one (the first
 * named 현행 기준선 unless they say otherwise) and deletes one after naming it in a confirmation.
 */
export function BaselinesPage() {
  const { user } = useAuth()
  const { project } = useBiz()
  const projectId = project?.id
  const admin = user?.role === 'ADMIN'
  const [meta, setMeta] = useState<Meta | null>(null)
  useEffect(() => {
    loadMeta().then(setMeta, () => {})
  }, [])
  const [rows, setRows] = useState<BaselineView[] | null>(null)
  const [error, setError] = useState('')
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [deleting, setDeleting] = useState<BaselineView | null>(null)

  const load = useCallback(async (p: number) => {
    try {
      const list = await api.get<BaselineView[]>(baselinesPath(p))
      setRows(list)
      if (list.length === 0) setName((n) => n || FIRST_BASELINE_NAME)
    } catch (e) {
      setError(errorText(e, '기준선을 불러오지 못했습니다.'))
    }
  }, [])
  useEffect(() => {
    if (projectId !== undefined) void load(projectId)
  }, [projectId, load])

  const create = async (e: FormEvent) => {
    e.preventDefault()
    if (projectId === undefined || name.trim() === '') return
    setBusy(true)
    setError('')
    try {
      await api.post(baselinesPath(projectId), { name: name.trim() })
      setName('')
      await load(projectId)
    } catch (err) {
      setError(errorText(err, '기준선을 만들지 못했습니다.'))
    } finally {
      setBusy(false)
    }
  }

  const remove = async (b: BaselineView): Promise<string | null> => {
    if (projectId === undefined) return null
    try {
      await api.del(`${baselinesPath(projectId)}/${b.id}`)
      await load(projectId)
      return null
    } catch (e) {
      return errorText(e, '기준선을 삭제하지 못했습니다.')
    }
  }

  return (
    <section className="page baselines">
      <h2>기준선</h2>
      <p className="meta">기준선을 만든 시점의 모든 항목과 연결을 그대로 보관합니다. 이후에 이름이 바뀌어도 기준선에서는 그때의 이름으로 보입니다.</p>
      {admin && (
        <form className="bnew" onSubmit={(e) => void create(e)}>
          <label className="field">
            <span>새 기준선 이름</span>
            <input className="inp" aria-label="새 기준선 이름" maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <button type="submit" className="btn primary" disabled={busy || name.trim() === ''}>{busy ? '만드는 중…' : '기준선 만들기'}</button>
        </form>
      )}
      {error && <p className="error" role="alert">{error}</p>}
      {rows !== null && rows.length === 0 && <p className="meta">아직 기준선이 없습니다.</p>}
      {rows !== null && rows.length > 0 && (
        <table className="tbl" aria-label="기준선 목록">
          <thead>
            <tr><th>이름</th><th>만든 사람</th><th>만든 시각</th><th>항목</th><th>연결</th><th>목록</th>{admin && <th />}</tr>
          </thead>
          <tbody>
            {rows.map((b) => (
              <tr key={b.id} aria-label={b.name}>
                <td className="nowrap">{b.name}</td>
                <td className="nowrap">{b.createdBy.name}</td>
                <td className="nowrap">{seoulText(b.createdAt)}</td>
                <td className="num">{b.itemCount.toLocaleString('ko-KR')}</td>
                <td className="num">{b.linkCount.toLocaleString('ko-KR')}</td>
                <td>
                  <span className="blists">
                    {meta?.itemTypes.map((t) => <Link key={t.code} to={`/baselines/${b.id}/lists/${t.code}`}>{t.label}</Link>)}
                  </span>
                </td>
                {admin && (
                  <td className="nowrap">
                    <button type="button" className="btn sm" onClick={() => setDeleting(b)}>삭제</button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {deleting && <ConfirmDelete baseline={deleting} onConfirm={() => remove(deleting)} onClose={() => setDeleting(null)} />}
    </section>
  )
}

/** Deleting a baseline drops its copy for good: the dialog names it, and Esc or 취소 leaves it. */
function ConfirmDelete({ baseline, onConfirm, onClose }: {
  baseline: BaselineView
  /** Resolves to null when deleted, else why not. */
  onConfirm: () => Promise<string | null>
  onClose: () => void
}) {
  const titleId = useId()
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const confirm = async () => {
    setBusy(true)
    const why = await onConfirm()
    if (why === null) {
      onClose()
      return
    }
    setError(why)
    setBusy(false)
  }
  return createPortal(
    <div className="backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog card" role="alertdialog" aria-modal="true" aria-labelledby={titleId}
        onKeyDown={(e) => {
          if (e.key !== 'Escape') return
          e.preventDefault()
          onClose()
        }}>
        <h3 id={titleId}>기준선 &lsquo;{baseline.name}&rsquo;을(를) 삭제할까요?</h3>
        <p className="meta">
          {baseline.itemCount.toLocaleString('ko-KR')}개 항목과 {baseline.linkCount.toLocaleString('ko-KR')}개 연결의 사본이 지워지며 되돌릴 수 없습니다.
          현재 항목은 바뀌지 않습니다.
        </p>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="mactions">
          <div className="grow" />
          <button type="button" className="btn" autoFocus onClick={onClose}>취소</button>
          <button type="button" className="btn danger" disabled={busy} onClick={() => void confirm()}>삭제</button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
