import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { Navigate } from 'react-router'
import { ApiError, api } from '../../api/http'
import { useAuth } from '../../auth/AuthContext'
import { useBiz } from '../../biz/BizContext'
import { indented } from '../../biz/tree'
import { loadMeta, type Meta } from '../../meta'
import { can } from '../../permissions'
import { ConfirmDialog } from '../../ui/Dialog'
import { ErrorNote, Loading } from '../../ui/State'
import { CopyFromBiz } from './TemplateCopy'
import { FIELD_TYPE_LABELS, moveItem, parseChoices } from './templateEdit'

interface FieldDef {
  key: string
  label: string
  type: string
  options: { choices?: string[]; refType?: string }
  required: boolean
  bizId: number | null
  help?: string | null
}

interface Template {
  type: string
  version: number
  statuses: string[]
  fields: FieldDef[]
}

interface Overrides {
  added: FieldDef[]
  hidden: string[]
}

const EMPTY_NEW = { label: '', type: 'TEXT', required: false, choices: '', refType: '', help: '' }

/** The longest 칸 설명 (req.template.TemplateService). */
const HELP_MAX = 200

/**
 * The fields, statuses and per-업무 overrides of each item type's template: the 업무 parts (and a copy from another 업무) by
 * REGISTER_TEAM, the rest by PROJECT_SETTINGS. Fields go by their names; the internal key shows on hover to an admin only.
 */
export function TemplatesPage() {
  const { user } = useAuth()
  const { project, bizList } = useBiz()
  const [meta, setMeta] = useState<Meta | null>(null)
  const [type, setType] = useState('')
  const [tpl, setTpl] = useState<Template | null>(null)
  const [bizId, setBizId] = useState<number | ''>('')
  const [over, setOver] = useState<Overrides | null>(null)
  const [statusText, setStatusText] = useState('')
  const [form, setForm] = useState(EMPTY_NEW)
  const [bizForm, setBizForm] = useState(EMPTY_NEW)
  const [error, setError] = useState('')
  const [deleting, setDeleting] = useState<FieldDef | null>(null)

  useEffect(() => {
    loadMeta().then((m) => {
      setMeta(m)
      setType((t) => t || m.itemTypes[0]?.code || '')
    }).catch(() => setError('기본 정보를 불러오지 못했습니다. 새로 고쳐 보세요.'))
  }, [])

  const projectId = project?.id
  const load = useCallback(async () => {
    if (!projectId || !type) return
    try {
      const t = await api.get<Template>(`/api/projects/${projectId}/templates/${type}`)
      setTpl(t)
      setStatusText(t.statuses.join('\n'))
      setOver(bizId === '' ? null : await api.get<Overrides>(`/api/admin/projects/${projectId}/templates/${type}/overrides?biz=${bizId}`))
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '템플릿을 불러오지 못했습니다. 새로 고쳐 보세요.')
    }
  }, [projectId, type, bizId])

  useEffect(() => {
    void load()
  }, [load])

  async function guard(action: () => Promise<void>) {
    setError('')
    try {
      await action()
      await load()
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '요청을 처리하지 못했습니다. 잠시 뒤 다시 해 보세요.')
    }
  }

  if (!can(user, 'REGISTER_TEAM')) return <Navigate to="/" replace />
  if (!project || !meta) return <Loading />
  const base = `/api/admin/projects/${project.id}/templates/${type}`
  // The common fields and the statuses show in every 업무: the project's settings, read-only to whoever registers a team.
  const settings = can(user, 'PROJECT_SETTINGS')
  const typeMeta = meta.itemTypes.find((t) => t.code === type)
  const isChild = typeMeta?.kind === 'CHILD'
  const fields = tpl?.fields ?? []

  const options = (f: typeof EMPTY_NEW) =>
    f.type === 'SELECT' || f.type === 'MULTI_SELECT' ? { choices: parseChoices(f.choices) }
      : f.type === 'ITEM_REF' ? { refType: f.refType } : {}

  const add = (e: FormEvent, f: typeof EMPTY_NEW, forBiz: number | null, reset: () => void) => {
    e.preventDefault()
    void guard(async () => {
      await api.post(`${base}/fields`, { label: f.label, type: f.type, required: f.required, options: options(f), bizId: forBiz, help: f.help })
      reset()
    })
  }

  const patch = (f: FieldDef, change: Partial<Pick<FieldDef, 'label' | 'required' | 'options' | 'help'>>) =>
    guard(async () => {
      await api.patch(`${base}/fields/${f.key}`, {
        label: change.label ?? f.label, required: change.required ?? f.required, options: change.options ?? f.options, help: change.help ?? f.help ?? '',
      })
    })

  const remove = (f: FieldDef) => setDeleting(f)
  const removeNow = async (f: FieldDef) => {
    try {
      await api.del(`${base}/fields/${f.key}`)
      await load()
      return null
    } catch (e) {
      return e instanceof ApiError ? e.message : '칸을 삭제하지 못했습니다. 잠시 뒤 다시 해 보세요.'
    }
  }

  const move = (i: number, delta: -1 | 1) => {
    const keys = moveItem(fields.map((f) => f.key), i, delta)
    void guard(async () => { await api.put(`${base}/order`, { keys }) })
  }

  const setHidden = (key: string, hide: boolean) => {
    if (bizId === '' || !over) return
    const keys = hide ? [...over.hidden, key] : over.hidden.filter((k) => k !== key)
    void guard(async () => { await api.put(`${base}/hidden`, { bizId, keys }) })
  }

  const saveStatuses = () =>
    guard(async () => { await api.put(`${base}/statuses`, { statuses: parseChoices(statusText) }) })

  const newFieldForm = (f: typeof EMPTY_NEW, set: (v: typeof EMPTY_NEW) => void, forBiz: number | null, label: string) => (
    <form className="inline-form" onSubmit={(e) => add(e, f, forBiz, () => set(EMPTY_NEW))}>
      <label className="field"><span>이름</span>
        <input className="inp" aria-label={`${label} 이름`} value={f.label} onChange={(e) => set({ ...f, label: e.target.value })} />
      </label>
      <label className="field"><span>유형</span>
        <select className="sel" aria-label={`${label} 유형`} value={f.type} onChange={(e) => set({ ...f, type: e.target.value })}>
          {meta.fieldTypes.map((t) => <option key={t} value={t}>{FIELD_TYPE_LABELS[t] ?? t}</option>)}
        </select>
      </label>
      {(f.type === 'SELECT' || f.type === 'MULTI_SELECT') && (
        <label className="field"><span>선택지 (쉼표 또는 줄바꿈)</span>
          <input className="inp" aria-label={`${label} 선택지`} value={f.choices} onChange={(e) => set({ ...f, choices: e.target.value })} />
        </label>
      )}
      {f.type === 'ITEM_REF' && (
        <label className="field"><span>참조 유형</span>
          <select className="sel" aria-label={`${label} 참조 유형`} value={f.refType} onChange={(e) => set({ ...f, refType: e.target.value })}>
            <option value="">선택</option>
            {meta.itemTypes.map((t) => <option key={t.code} value={t.code}>{t.label}</option>)}
          </select>
        </label>
      )}
      <label className="field"><span>필수</span>
        <input type="checkbox" aria-label={`${label} 필수`} checked={f.required} onChange={(e) => set({ ...f, required: e.target.checked })} />
      </label>
      <label className="field"><span>칸 설명 (입력칸 아래에 보입니다)</span>
        <input className="inp" aria-label={`${label} 설명`} maxLength={HELP_MAX} value={f.help} onChange={(e) => set({ ...f, help: e.target.value })} />
      </label>
      <button className="btn primary" type="submit" disabled={!f.label.trim()}>칸 추가</button>
    </form>
  )

  return (
    <section className="page">
      <h2>템플릿 관리</h2>
      {error && <ErrorNote>{error}</ErrorNote>}
      <label className="field">
        <span>항목 유형</span>
        <select className="sel" aria-label="항목 유형" value={type} onChange={(e) => { setType(e.target.value); setTpl(null) }}>
          {meta.itemTypes.map((t) => <option key={t.code} value={t.code}>{t.label}</option>)}
        </select>
      </label>
      {tpl && <p className="meta">버전 {tpl.version}</p>}

      <h3>칸 (프로젝트 공통)</h3>
      {settings ? (<>
        <table className="tbl" aria-label="칸">
          <thead><tr><th>순서</th><th>이름</th><th>유형</th><th>필수</th><th>선택지</th><th>칸 설명</th><th><span className="sr">삭제</span></th></tr></thead>
          <tbody>
            {fields.map((f, i) => (
              <tr key={`${f.key}:${f.label}:${(f.options.choices ?? []).join('|')}:${f.help ?? ''}`}>
                <td>
                  <button className="btn sm" type="button" aria-label={`${f.label} 위로`} disabled={i === 0} onClick={() => move(i, -1)}>↑</button>
                  <button className="btn sm" type="button" aria-label={`${f.label} 아래로`} disabled={i === fields.length - 1} onClick={() => move(i, 1)}>↓</button>
                </td>
                <td>
                  <input className="inp" aria-label={`${f.label} 이름`} title={f.key} defaultValue={f.label}
                    onBlur={(e) => { if (e.target.value.trim() && e.target.value !== f.label) void patch(f, { label: e.target.value }) }} />
                </td>
                <td>{FIELD_TYPE_LABELS[f.type] ?? f.type}</td>
                <td>
                  <input type="checkbox" aria-label={`${f.label} 필수`} checked={f.required}
                    onChange={(e) => void patch(f, { required: e.target.checked })} />
                </td>
                <td>
                  {f.options.choices && (
                    <input className="inp" aria-label={`${f.label} 선택지`} defaultValue={f.options.choices.join(', ')}
                      onBlur={(e) => {
                        const choices = parseChoices(e.target.value)
                        if (choices.length && choices.join('\u0000') !== f.options.choices?.join('\u0000')) void patch(f, { options: { choices } })
                      }} />
                  )}
                  {f.options.refType && <span className="meta">{meta.itemTypes.find((t) => t.code === f.options.refType)?.label}</span>}
                </td>
                <td>
                  <input className="inp" aria-label={`${f.label} 설명`} maxLength={HELP_MAX} defaultValue={f.help ?? ''}
                    onBlur={(e) => { if (e.target.value.trim() !== (f.help ?? '')) void patch(f, { help: e.target.value.trim() }) }} />
                </td>
                <td><button className="btn sm" type="button" aria-label={`${f.label} 삭제`} onClick={() => remove(f)}>삭제</button></td>
              </tr>
            ))}
          </tbody>
        </table>
        {newFieldForm(form, setForm, null, '새 칸')}
      </>) : (<>
        <p className="meta">공통 칸과 상태는 모든 업무에 보입니다. 관리자가 정합니다. 업무마다 다른 것은 아래 업무별 설정에서 바꿉니다.</p>
        <table className="tbl" aria-label="공통 칸">
          <thead><tr><th>이름</th><th>유형</th><th>필수</th><th>선택지</th><th>칸 설명</th></tr></thead>
          <tbody>
            {fields.map((f) => (
              <tr key={f.key}>
                <td>{f.label}</td>
                <td>{FIELD_TYPE_LABELS[f.type] ?? f.type}</td>
                <td>{f.required ? '필수' : ''}</td>
                <td className="meta">
                  {f.options.choices?.join(', ')}
                  {f.options.refType && meta.itemTypes.find((t) => t.code === f.options.refType)?.label}
                </td>
                <td className="meta">{f.help}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </>)}

      <h3>업무별 설정</h3>
      <label className="field">
        <span>업무</span>
        <select className="sel" aria-label="업무 선택" value={bizId} onChange={(e) => setBizId(e.target.value === '' ? '' : Number(e.target.value))}>
          <option value="">선택</option>
          {bizList.map((b) => <option key={b.id} value={b.id}>{indented(bizList, b)}</option>)}
        </select>
      </label>
      {bizId !== '' && (
        <>
          <h4>다른 업무에서 복사</h4>
          <CopyFromBiz projectId={project.id} target={bizId} bizList={bizList} onCopied={() => void load()} />
        </>
      )}
      {bizId !== '' && over && (
        <>
          <h4>숨길 공통 칸</h4>
          <ul className="plain">
            {fields.filter((f) => f.bizId === null).map((f) => (
              <li key={f.key}>
                <label>
                  <input type="checkbox" aria-label={`${f.label} 숨김`} checked={over.hidden.includes(f.key)}
                    onChange={(e) => setHidden(f.key, e.target.checked)} /> {f.label}
                </label>
              </li>
            ))}
          </ul>
          <h4>이 업무가 추가한 칸</h4>
          {over.added.length === 0 && <p className="meta">추가한 칸이 없습니다.</p>}
          <ul className="plain">
            {over.added.map((f) => (
              <li key={f.key}>
                {f.label} <span className="meta">({FIELD_TYPE_LABELS[f.type] ?? f.type}{f.required ? ', 필수' : ''})</span>{' '}
                <input className="inp" key={`${f.key}:${f.help ?? ''}`} aria-label={`${f.label} 설명`} placeholder="칸 설명" maxLength={HELP_MAX}
                  defaultValue={f.help ?? ''} onBlur={(e) => { if (e.target.value.trim() !== (f.help ?? '')) void patch(f, { help: e.target.value.trim() }) }} />{' '}
                <button className="btn sm" type="button" aria-label={`${f.label} 삭제`} onClick={() => remove(f)}>삭제</button>
              </li>
            ))}
          </ul>
          {newFieldForm(bizForm, setBizForm, bizId, '업무 칸')}
        </>
      )}

      <h3>상태</h3>
      {isChild ? (
        <p className="meta">하위 항목은 상태를 갖지 않습니다.</p>
      ) : typeMeta?.workflow ? (
        <p className="meta">상태는 진행 절차가 정합니다: {tpl?.statuses.join(' · ')}</p>
      ) : typeMeta?.signOff ? (
        <p className="meta">상태는 정해져 있습니다: {tpl?.statuses.join(' · ')}. {typeMeta.signOff}은 그 업무의 BA나 관리자가 정합니다.</p>
      ) : !settings ? (
        <p className="meta">상태: {tpl?.statuses.join(' · ')}. 상태는 관리자가 정합니다.</p>
      ) : (
        <div>
          <label className="field">
            <span>상태 목록 (한 줄에 하나, 위에서부터 진행 순서)</span>
            <textarea className="inp" aria-label="상태 목록" rows={6} value={statusText} onChange={(e) => setStatusText(e.target.value)} />
          </label>
          <button className="btn primary" type="button" onClick={() => void saveStatuses()}>상태 저장</button>
        </div>
      )}
      {deleting && (
        <ConfirmDialog title={`'${deleting.label}' 칸을 삭제할까요?`} note="이미 적힌 값은 지우지 않고 남겨 둡니다." submitLabel="삭제"
          onConfirm={() => removeNow(deleting)} onClose={() => setDeleting(null)} />
      )}
    </section>
  )
}
