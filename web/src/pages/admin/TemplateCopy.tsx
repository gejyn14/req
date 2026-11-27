import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError, api } from '../../api/http'
import type { BizItem } from '../../biz/BizContext'
import { loadMeta, type Meta } from '../../meta'
import { seoulText } from '../../time'
import { FIELD_TYPE_LABELS } from './templateEdit'

export interface FieldRef {
  key: string
  label: string
}

/** What a copy changes in the target 업무 for one item type (req.template.TemplateCopies.TypeChange). */
export interface TypeChange {
  type: string
  hide: FieldRef[]
  show: FieldRef[]
  add: { key: string; label: string; type: string; required: boolean }[]
  own: string[]
}

interface Named {
  id: number
  name: string
}

/** What undo would take off the 업무's lists (req.template.TemplateCopies.UndoAsk): asked before it. */
export interface UndoAsk {
  filled: number
  fields: { type: string; key: string; label: string; filled: number }[]
}

export interface TemplateCopy {
  id: number
  from: Named
  to: Named
  by: Named
  at: string
  undoneBy: Named | null
  undoneAt: string | null
  changes: TypeChange[]
}

interface Props {
  projectId: number
  target: number
  bizList: BizItem[]
  /** After a copy or an undo: the page shows the 업무's settings again. */
  onCopied: () => void
}

const counts = (c: TypeChange) =>
  [['숨김', c.hide.length], ['다시 보임', c.show.length], ['추가', c.add.length]].filter(([, n]) => n).map(([w, n]) => `${w} ${n}`).join(', ')

/** 다른 업무에서 복사 (F45): one 업무's hidden common fields and added fields, for the types chosen, after a preview; and undo. */
export function CopyFromBiz({ projectId, target, bizList, onCopied }: Props) {
  const [meta, setMeta] = useState<Meta | null>(null)
  const [from, setFrom] = useState<number | ''>('')
  const [preview, setPreview] = useState<TypeChange[] | null>(null)
  const [chosen, setChosen] = useState<string[]>([])
  const [history, setHistory] = useState<TemplateCopy[]>([])
  const [busy, setBusy] = useState(false)
  const [asking, setAsking] = useState<{ id: number; ask: UndoAsk } | null>(null)
  const opener = useRef<HTMLButtonElement | null>(null)
  const cancel = useRef<HTMLButtonElement | null>(null)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const base = `/api/admin/projects/${projectId}/template-copies`

  useEffect(() => {
    loadMeta().then(setMeta).catch(() => setError('기본 정보를 불러오지 못했습니다. 새로 고쳐 보세요.'))
  }, [])

  const loadHistory = useCallback(async () => {
    setHistory(await api.get<TemplateCopy[]>(`${base}?biz=${target}`))
  }, [base, target])

  useEffect(() => {
    setFrom('')
    setNotice('')
    loadHistory().catch(() => setError('복사 기록을 불러오지 못했습니다. 새로 고쳐 보세요.'))
  }, [loadHistory])

  useEffect(() => {
    setPreview(null)
    if (from === '') return
    let live = true
    api.get<TypeChange[]>(`${base}/preview?from=${from}&to=${target}`).then((p) => {
      if (!live) return
      setPreview(p)
      setChosen(p.map((c) => c.type))
    }).catch((e) => setError(e instanceof ApiError ? e.message : '미리보기를 불러오지 못했습니다. 새로 고쳐 보세요.'))
    return () => { live = false }
  }, [base, from, target])

  const label = (type: string) => meta?.itemTypes.find((t) => t.code === type)?.label ?? type

  async function run(action: () => Promise<string>) {
    setBusy(true)
    setError('')
    try {
      setNotice(await action())
      await loadHistory()
      onCopied()
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '요청을 처리하지 못했습니다. 잠시 뒤 다시 해 보세요.')
    } finally {
      setBusy(false)
    }
  }

  const copy = () => run(async () => {
    const r = await api.post<{ id: number | null; changes: TypeChange[] }>(base, { from, to: target, types: chosen })
    setFrom('')
    return r.id === null ? '이미 같습니다. 바뀐 것이 없습니다.' : `${r.changes.length}종을 복사했습니다. 아래 기록에서 되돌릴 수 있습니다.`
  })

  // Undo deletes the fields the copy added even if people typed into them since: it says so, with how many, and asks.
  const ask = async (c: TemplateCopy, button: HTMLButtonElement) => {
    opener.current = button
    setError('')
    try {
      setAsking({ id: c.id, ask: await api.get<UndoAsk>(`${base}/${c.id}/undo`) })
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '되돌릴 내용을 불러오지 못했습니다. 새로 고쳐 보세요.')
    }
  }
  useEffect(() => {
    if (asking) cancel.current?.focus()
  }, [asking])
  const stopAsking = () => {
    setAsking(null)
    opener.current?.focus()
  }
  const askText = (a: UndoAsk) => a.fields.length === 0
    ? '되돌리면 숨김과 다시 보임을 복사하기 전으로 돌립니다. 목록에서 빠지는 칸은 없습니다.'
    : `되돌리면 ${a.fields.map((f) => `${label(f.type)}의 ${f.label}`).join(', ')} 칸이 이 업무의 목록에서 빠집니다. 값이 있는 항목 ${a.filled.toLocaleString('ko-KR')}개. 값은 지우지 않고 남겨 둡니다.`

  const undo = (c: TemplateCopy) => run(async () => {
    setAsking(null)
    await api.post(`${base}/${c.id}/undo`)
    return `${c.from.name}에서 복사한 것을 되돌렸습니다.`
  })

  const toggle = (type: string, on: boolean) =>
    setChosen((all) => (on ? preview?.map((c) => c.type).filter((t) => t === type || all.includes(t)) ?? all : all.filter((t) => t !== type)))

  return (
    <div className="copybiz">
      <label className="field">
        <span>복사해 올 업무</span>
        <select className="sel" aria-label="복사해 올 업무" value={from} disabled={busy}
          onChange={(e) => { setNotice(''); setFrom(e.target.value === '' ? '' : Number(e.target.value)) }}>
          <option value="">고르기</option>
          {bizList.filter((b) => b.id !== target).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
        </select>
      </label>
      <p className="meta">숨긴 공통 칸과 추가한 칸을 그 업무와 같게 맞춥니다. 상태는 프로젝트 공통이라 복사하지 않습니다. 이 업무가 추가한 칸은 지우지 않습니다.</p>
      {error && <p className="error" role="alert">{error}</p>}
      {notice && <p className="meta" role="status">{notice}</p>}
      {preview && preview.length === 0 && <p className="meta">이미 같습니다. 복사할 것이 없습니다.</p>}
      {preview && preview.length > 0 && (
        <>
          <table className="tbl">
            <caption>복사하면 바뀌는 것</caption>
            <thead><tr><th scope="col">항목 유형</th><th scope="col">바뀌는 것</th></tr></thead>
            <tbody>
              {preview.map((c) => (
                <tr key={c.type}>
                  <th scope="row">
                    <label className="nowrap">
                      <input type="checkbox" aria-label={`${label(c.type)} 복사`} checked={chosen.includes(c.type)}
                        onChange={(e) => toggle(c.type, e.target.checked)} /> {label(c.type)}
                    </label>
                  </th>
                  <td>
                    <dl className="changes">
                      {c.hide.length > 0 && <><dt>숨김</dt><dd>{c.hide.map((f) => f.label).join(', ')}</dd></>}
                      {c.show.length > 0 && <><dt>다시 보임</dt><dd>{c.show.map((f) => f.label).join(', ')}</dd></>}
                      {c.add.length > 0 && (
                        <><dt>추가</dt><dd>{c.add.map((f) => `${f.label} (${FIELD_TYPE_LABELS[f.type] ?? f.type}${f.required ? ', 필수' : ''})`).join(', ')}</dd></>
                      )}
                      {c.own.length > 0 && <><dt>그대로 둠</dt><dd>{c.own.join(', ')}</dd></>}
                    </dl>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <button className="btn primary" type="button" disabled={busy || chosen.length === 0} onClick={() => void copy()}>
            고른 {chosen.length}종 복사
          </button>
        </>
      )}
      {history.length > 0 && (
        <>
          <h5>복사 기록</h5>
          <ul className="plain" aria-label="복사 기록">
            {history.map((c) => (
              <li key={c.id}>
                <span className="nowrap">{seoulText(c.at)}</span> {c.by.name} · {c.from.name}에서 복사 ·{' '}
                {c.changes.map((t) => `${label(t.type)}: ${counts(t)}`).join('; ')}{' '}
                {c.undoneAt ? (
                  <span className="meta">되돌림 ({c.undoneBy?.name}, {seoulText(c.undoneAt)})</span>
                ) : (
                  <button className="btn sm" type="button" disabled={busy} aria-expanded={asking?.id === c.id}
                    onClick={(e) => void ask(c, e.currentTarget)}>되돌리기</button>
                )}
                {asking?.id === c.id && (
                  <div className="undoask" role="group" aria-labelledby={`undoask-${c.id}`}>
                    <p id={`undoask-${c.id}`}>{askText(asking.ask)}</p>
                    <button className="btn sm danger" type="button" disabled={busy} onClick={() => void undo(c)}>그래도 되돌리기</button>
                    <button className="btn sm" type="button" ref={cancel} onClick={stopAsking}>취소</button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  )
}
