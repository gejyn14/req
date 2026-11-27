import { useCallback, useEffect, useId, useState, type FormEvent } from 'react'
import { createPortal } from 'react-dom'
import { Link } from 'react-router'
import { api, ApiError } from '../api/http'
import { useAuth } from '../auth/AuthContext'
import { useBiz } from '../biz/BizContext'
import { loadMeta, type Meta } from '../meta'
import { can } from '../permissions'
import { seoulText } from '../time'
import { baselineBiz, baselinesPath, baselineStagesPath, FIRST_BASELINE_NAME, type BaselineStage, type BaselineView } from './api'
import './baseline.css'

const errorText = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback)

/**
 * /baselines — the project's baselines, newest first, each list of each opening as it was, filtered to those that keep
 * one 업무. TAKE_BASELINE takes one at a 단계 (the first named 현행 기준선 unless they say otherwise) of every 업무 or of
 * those picked (F47); DELETE_BASELINE deletes one after naming it in a confirmation; PROJECT_SETTINGS keeps the list of 단계.
 */
export function BaselinesPage() {
  const { user } = useAuth()
  const { project, bizList } = useBiz()
  const projectId = project?.id
  const take = can(user, 'TAKE_BASELINE')
  const deletes = can(user, 'DELETE_BASELINE')
  const keepsStages = can(user, 'PROJECT_SETTINGS')
  const [meta, setMeta] = useState<Meta | null>(null)
  useEffect(() => {
    loadMeta().then(setMeta, () => {})
  }, [])
  const [rows, setRows] = useState<BaselineView[] | null>(null)
  const [stages, setStages] = useState<BaselineStage[] | null>(null)
  const [error, setError] = useState('')
  const [name, setName] = useState('')
  const [stageId, setStageId] = useState<number | null>(null)
  /** null: every 업무; else the ids picked. */
  const [picked, setPicked] = useState<number[] | null>(null)
  const [only, setOnly] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [deleting, setDeleting] = useState<BaselineView | null>(null)

  const load = useCallback(async (p: number) => {
    try {
      const list = await api.get<BaselineView[]>(baselinesPath(p))
      setRows(list)
      if (list.length === 0) setName((n) => n || FIRST_BASELINE_NAME)
    } catch (e) {
      setError(errorText(e, '기준선을 불러오지 못했습니다. 새로 고쳐 보세요.'))
    }
  }, [])
  const loadStages = useCallback(async (p: number) => {
    try {
      setStages(await api.get<BaselineStage[]>(baselineStagesPath(p)))
    } catch (e) {
      setError(errorText(e, '단계를 불러오지 못했습니다. 새로 고쳐 보세요.'))
    }
  }, [])
  useEffect(() => {
    if (projectId === undefined) return
    void load(projectId)
    if (take || keepsStages) void loadStages(projectId)
  }, [projectId, take, keepsStages, load, loadStages])
  const stage = stages?.some((s) => s.id === stageId) ? stageId : stages?.[0]?.id ?? null
  const bizIds = picked?.filter((id) => bizList.some((b) => b.id === id)) ?? null
  const shown = only === null ? rows : rows?.filter((b) => b.biz === null || b.biz.some((z) => z.id === only)) ?? null

  const create = async (e: FormEvent) => {
    e.preventDefault()
    if (projectId === undefined || name.trim() === '' || bizIds?.length === 0) return
    setBusy(true)
    setError('')
    try {
      await api.post(baselinesPath(projectId), {
        name: name.trim(),
        ...(stage === null ? {} : { stageId: stage }),
        ...(bizIds === null ? {} : { bizIds }),
      })
      setName('')
      await Promise.all([load(projectId), loadStages(projectId)])
    } catch (err) {
      setError(errorText(err, '기준선을 만들지 못했습니다. 잠시 뒤 다시 해 보세요.'))
    } finally {
      setBusy(false)
    }
  }

  const remove = async (b: BaselineView): Promise<string | null> => {
    if (projectId === undefined) return null
    try {
      await api.del(`${baselinesPath(projectId)}/${b.id}`)
      await Promise.all([load(projectId), loadStages(projectId)])
      return null
    } catch (e) {
      return errorText(e, '기준선을 삭제하지 못했습니다. 잠시 뒤 다시 해 보세요.')
    }
  }

  return (
    <section className="page baselines">
      <h2>기준선</h2>
      <p className="meta">
        기준선을 만든 시점의 항목, 연결, 문서와 그림을 그대로 보관합니다. 업무를 골라 만들면 그 업무의 항목과 문서, 그 항목에 닿는 연결을 담습니다. 다른 업무 쪽 끝은 그때의 코드와 이름으로 남깁니다.
        이후에 이름이 바뀌어도 기준선에서는 그때의 이름으로 보입니다.
      </p>
      {take && (
        <form className="bnew" onSubmit={(e) => void create(e)}>
          <label className="field">
            <span>새 기준선 이름</span>
            <input className="inp" aria-label="새 기준선 이름" maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <label className="field">
            <span>단계</span>
            <select className="inp" aria-label="단계" value={stage ?? ''} disabled={!stages?.length} onChange={(e) => setStageId(Number(e.target.value))}>
              {stages?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </label>
          <fieldset className="bscope">
            <legend>담을 업무</legend>
            <label><input type="radio" name="bscope" checked={picked === null} onChange={() => setPicked(null)} />모든 업무</label>
            <label><input type="radio" name="bscope" checked={picked !== null} onChange={() => setPicked([])} />고른 업무만</label>
            {picked !== null && (
              <span className="bscopebiz">
                {bizList.map((b) => (
                  <label key={b.id}>
                    <input type="checkbox" checked={picked.includes(b.id)}
                      onChange={(e) => setPicked(e.target.checked ? [...picked, b.id] : picked.filter((id) => id !== b.id))} />
                    {b.name}
                  </label>
                ))}
              </span>
            )}
          </fieldset>
          <button type="submit" className="btn primary" disabled={busy || name.trim() === '' || bizIds?.length === 0}>
            {busy ? '만드는 중…' : '기준선 만들기'}
          </button>
        </form>
      )}
      {rows !== null && rows.length > 0 && bizList.length > 0 && (
        <label className="field bfilter">
          <span>업무</span>
          <select className="inp" aria-label="업무로 거르기" value={only ?? ''} onChange={(e) => setOnly(e.target.value === '' ? null : Number(e.target.value))}>
            <option value="">모든 기준선</option>
            {bizList.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        </label>
      )}
      {error && <p className="error" role="alert">{error}</p>}
      {rows !== null && rows.length === 0 && <p className="meta">아직 기준선이 없습니다.</p>}
      {shown !== null && shown.length > 0 && (
        <table className="tbl" aria-label="기준선 목록">
          <thead>
            <tr><th>이름</th><th>단계</th><th>업무</th><th>만든 사람</th><th>만든 시각</th><th>항목</th><th>연결</th><th>문서</th><th>목록</th>{deletes && <th />}</tr>
          </thead>
          <tbody>
            {shown.map((b) => (
              <tr key={b.id} aria-label={b.name}>
                <td className="nowrap">{b.name}</td>
                <td className="nowrap">{b.stage.name}</td>
                <td>{baselineBiz(b)}</td>
                <td className="nowrap">{b.createdBy.name}</td>
                <td className="nowrap">{seoulText(b.createdAt)}</td>
                <td className="num">{b.itemCount.toLocaleString('ko-KR')}</td>
                <td className="num">{b.linkCount.toLocaleString('ko-KR')}</td>
                <td className="num">{b.documentCount.toLocaleString('ko-KR')}</td>
                <td>
                  <span className="blists">
                    {meta?.itemTypes.map((t) => <Link key={t.code} to={`/baselines/${b.id}/lists/${t.code}`}>{t.label}</Link>)}
                  </span>
                </td>
                {deletes && (
                  <td className="nowrap">
                    <button type="button" className="btn sm" onClick={() => setDeleting(b)}>삭제</button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {keepsStages && stages && projectId !== undefined && (
        <Stages projectId={projectId} stages={stages} onChange={() => Promise.all([loadStages(projectId), load(projectId)]).then(() => {})} />
      )}
      {deleting && <ConfirmDelete baseline={deleting} onConfirm={() => remove(deleting)} onClose={() => setDeleting(null)} />}
    </section>
  )
}

/** ADMIN's list of 단계: one renamed, one added at the end, one no baseline stands for deleted. */
function Stages({ projectId, stages, onChange }: { projectId: number; stages: BaselineStage[]; onChange: () => Promise<void> }) {
  const [adding, setAdding] = useState('')
  const [error, setError] = useState('')
  const run = async (act: () => Promise<unknown>, fallback: string) => {
    setError('')
    try {
      await act()
      await onChange()
      return true
    } catch (e) {
      setError(errorText(e, fallback))
      return false
    }
  }
  const add = async (e: FormEvent) => {
    e.preventDefault()
    const n = adding.trim()
    if (n === '') return
    if (await run(() => api.post(baselineStagesPath(projectId), { name: n }), '단계를 추가하지 못했습니다. 잠시 뒤 다시 해 보세요.')) setAdding('')
  }
  return (
    <section className="bstages" aria-label="단계">
      <h3>단계</h3>
      <p className="meta">기준선마다 단계를 하나 고릅니다. 기준선이 하나라도 있는 단계는 지울 수 없습니다.</p>
      <ul className="bstagelist" aria-label="단계 목록">
        {stages.map((s) => (
          <StageRow key={`${s.id}:${s.name}`} stage={s}
            onRename={(n) => run(() => api.put(`${baselineStagesPath(projectId)}/${s.id}`, { name: n }), '단계 이름을 바꾸지 못했습니다. 잠시 뒤 다시 해 보세요.')}
            onDelete={() => run(() => api.del(`${baselineStagesPath(projectId)}/${s.id}`), '단계를 지우지 못했습니다. 잠시 뒤 다시 해 보세요.')} />
        ))}
      </ul>
      <form className="bnew" onSubmit={(e) => void add(e)}>
        <input className="inp" aria-label="새 단계 이름" maxLength={40} value={adding} onChange={(e) => setAdding(e.target.value)} />
        <button type="submit" className="btn" disabled={adding.trim() === ''}>단계 추가</button>
      </form>
      {error && <p className="error" role="alert">{error}</p>}
    </section>
  )
}

function StageRow({ stage, onRename, onDelete }: { stage: BaselineStage; onRename: (name: string) => Promise<boolean>; onDelete: () => Promise<boolean> }) {
  const [name, setName] = useState(stage.name)
  const changed = name.trim() !== '' && name.trim() !== stage.name
  return (
    <li>
      <input className="inp" aria-label={`${stage.name} 이름`} maxLength={40} value={name} onChange={(e) => setName(e.target.value)} />
      <span className="meta">기준선 {stage.baselines.toLocaleString('ko-KR')}개</span>
      <button type="button" className="btn sm" disabled={!changed} onClick={() => void onRename(name.trim())}>이름 저장</button>
      <button type="button" className="btn sm" disabled={stage.baselines > 0} title={stage.baselines > 0 ? '이 단계의 기준선이 있습니다' : undefined}
        onClick={() => void onDelete()}>삭제</button>
    </li>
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
          {baseline.itemCount.toLocaleString('ko-KR')}개 항목, {baseline.linkCount.toLocaleString('ko-KR')}개 연결과
          {' '}{baseline.documentCount.toLocaleString('ko-KR')}개 문서의 사본이 지워지며 되돌릴 수 없습니다. 현재 항목은 바뀌지 않습니다.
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
