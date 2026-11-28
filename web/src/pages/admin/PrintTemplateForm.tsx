import { ImageUp, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { ApiError, api } from '../../api/http'
import { fillTemplate, logoSrc, PLACEHOLDERS, printTemplateAdminPath, printTemplatePath, type PrintTemplate } from '../../docview/api'
import { PICTURE_TYPES } from '../../richtext/pictures'
import { seoulText } from '../../time'
import { ErrorNote } from '../../ui/State'

type Text = Pick<PrintTemplate, 'titleFormat' | 'company' | 'header' | 'footer'>

const FIELDS: { key: keyof Text; label: string; hint: string }[] = [
  { key: 'titleFormat', label: '문서 제목 형식', hint: '표지와 파일 이름에 씁니다.' },
  { key: 'company', label: '회사·부서', hint: '표지에 씁니다.' },
  { key: 'header', label: '머리말', hint: '비우면 문서 제목을 씁니다.' },
  { key: 'footer', label: '꼬리말', hint: '비우면 회사·부서와 날짜를 씁니다.' },
]

const textOf = (t: PrintTemplate): Text => ({ titleFormat: t.titleFormat, company: t.company, header: t.header, footer: t.footer })

function merged(cur: Text, sent: Text, kept: Text): Text {
  const out = { ...cur }
  for (const f of FIELDS) if (cur[f.key] === sent[f.key]) out[f.key] = kept[f.key]
  return out
}

/**
 * 인쇄 양식 in 프로젝트 관리 (PROJECT_SETTINGS): how 문서로 보기 prints in this project. Each field is saved as it is
 * left, and a picture chosen becomes the logo at once; nothing is saved by hand.
 */
export function PrintTemplateForm({ projectId, projectName }: { projectId: number; projectName: string }) {
  const [saved, setSaved] = useState<PrintTemplate | null>(null)
  const [draft, setDraft] = useState<Text | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const file = useRef<HTMLInputElement>(null)
  useEffect(() => {
    let live = true
    api.get<PrintTemplate>(printTemplatePath(projectId)).then((t) => {
      if (!live) return
      setSaved(t)
      setDraft(textOf(t))
    }, () => live && setError('인쇄 양식을 불러오지 못했습니다. 새로 고쳐 보세요.'))
    return () => {
      live = false
    }
  }, [projectId])
  if (!saved || !draft) return error ? <ErrorNote>{error}</ErrorNote> : null

  /** `sent`: the lines the request carried. A line typed in meanwhile stays as typed; the others read as the server keeps them. */
  const keep = async (send: () => Promise<PrintTemplate>, sent: Text) => {
    setError('')
    setBusy(true)
    try {
      const t = await send()
      setSaved(t)
      setDraft((cur) => (cur ? merged(cur, sent, textOf(t)) : textOf(t)))
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '저장하지 못했습니다. 다시 해 보세요.')
    } finally {
      setBusy(false)
    }
  }
  const save = (text: Text, logoId: number | null) =>
    keep(() => api.put<PrintTemplate>(printTemplateAdminPath(projectId), { ...text, logoId }), text)
  const leave = () => {
    const before = textOf(saved)
    if (FIELDS.some((f) => draft[f.key] !== before[f.key])) void save(draft, saved.logo?.id ?? null)
  }
  const sample = fillTemplate(draft.titleFormat, { project: projectName, list: '화면', biz: '전체 업무', baseline: null, date: seoulText(new Date().toISOString()).slice(0, 10) })

  return (
    <>
      <h3>인쇄 양식</h3>
      <p className="meta">
        문서로 보기를 인쇄할 때 표지와 머리말, 꼬리말에 씁니다. 글자만 씁니다. {PLACEHOLDERS.map(([w]) => w).join(', ')}를 쓰면 인쇄할 때{' '}
        {PLACEHOLDERS.map(([, what]) => what).join(', ')}으로 바뀝니다.
      </p>
      {error && <ErrorNote>{error}</ErrorNote>}
      <div className="printform">
        {FIELDS.map((f) => (
          <div key={f.key} className="field">
            <label htmlFor={`print-${f.key}`}>{f.label}</label>
            <input id={`print-${f.key}`} className="inp" value={draft[f.key]} maxLength={200} aria-describedby={`print-${f.key}-hint`}
              onChange={(e) => setDraft({ ...draft, [f.key]: e.target.value })} onBlur={leave}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur()
              }} />
            <span id={`print-${f.key}-hint`} className="meta">{f.key === 'titleFormat' ? `예: ${sample || '(빈 제목)'} · ${f.hint}` : f.hint}</span>
          </div>
        ))}
        <div className="field">
          <span>로고</span>
          <div className="printlogo">
            {saved.logo ? <img src={logoSrc(saved.logo.id)} alt={`로고 ${saved.logo.fileName}`} /> : <span className="meta">로고 없음</span>}
            <button type="button" className="btn" disabled={busy} onClick={() => file.current?.click()}><ImageUp />{saved.logo ? '로고 바꾸기' : '로고 올리기'}</button>
            {saved.logo && (
              <button type="button" className="btn" disabled={busy} onClick={() => void save(textOf(saved), null)}><X />로고 지우기</button>
            )}
            <input ref={file} type="file" accept={PICTURE_TYPES} hidden aria-label="로고 파일" onChange={(e) => {
              const f = e.target.files?.[0]
              e.target.value = ''
              if (f) void keep(() => api.upload<PrintTemplate>(`${printTemplateAdminPath(projectId)}/logo`, f), textOf(saved))
            }} />
          </div>
          <span className="meta">표지와 머리말에 나옵니다. PNG, JPG 같은 그림 파일만 됩니다.</span>
        </div>
      </div>
      {saved.updatedAt && <p className="meta" role="status">{busy ? '저장 중…' : `저장됨 · ${seoulText(saved.updatedAt)}`}</p>}
    </>
  )
}
