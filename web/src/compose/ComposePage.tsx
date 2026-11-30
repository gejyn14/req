import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router'
import { ownerApi, type OwnerRef } from '../ab/api'
import { OwnerPick } from '../ab/OwnerPick'
import { useVariant } from '../ab/useVariant'
import { api, ApiError } from '../api/http'
import type { ItemDto, ResolvedTemplate } from '../api/types'
import { attachmentApi } from '../attachments/api'
import { useAuth } from '../auth/AuthContext'
import { useBiz } from '../biz/BizContext'
import { keyLabel, keymap } from '../keymap'
import { loadMeta, type Meta } from '../meta'
import { canCreate } from '../permissions'
import { RichBody } from '../richtext/RichBody'
import { useNotify } from '../sync/SyncContext'
import { seoulText } from '../time'
import { ErrorNote, Loading } from '../ui/State'
import type { SimilarItem } from './api'
import {
  canResume, canWrite, changed, draftOf, DRAFT_STATUS, emptyDraft, helpOf, PARTS, partAt, required, shows, similarQuery, TYPE,
  type Draft, type DraftKey,
} from './draft'
import { ComposeFiles, type ComposeFilesHandle } from './ComposeFiles'
import { ItemDrawer } from './ItemDrawer'
import { DraftSaver } from './saver'
import { SimilarList, useSimilar } from './SimilarList'
import './compose.css'

const errorText = (e: unknown) => (e instanceof ApiError ? e.message : '요청을 처리하지 못했습니다. 잠시 뒤 다시 해 보세요.')
const BODY_PLACEHOLDER = `바라는 점을 적으세요. 지금 화면을 캡처해 ${keyLabel(keymap.paste as string)}로 붙여 넣을 수 있습니다.`
export const LEFT_NOTE = '작성중으로 저장했습니다. 내 할 일의 작성 계속에서 이어 씁니다.'

/**
 * The requirement that leaving /write saved, by the history entry it was written in: going back to that entry opens it,
 * and a new /write is still a new one.
 */
const LEFT_KEY = 'req.write.left'
/** How long after the last keystroke what is written saves itself (as Notion does): there is no 저장 to press. */
export const AUTOSAVE_MS = 800
function rememberLeft(entry: string, id: number) {
  try {
    sessionStorage.setItem(LEFT_KEY, JSON.stringify({ entry, id }))
  } catch {
    // storage unavailable: coming back shows an empty page, and 작성 계속 still has it
  }
}
function takeLeft(entry: string): number | null {
  try {
    const left = JSON.parse(sessionStorage.getItem(LEFT_KEY) ?? 'null') as { entry: string; id: number } | null
    if (left?.entry !== entry) return null
    sessionStorage.removeItem(LEFT_KEY)
    return left.id
  } catch {
    return null
  }
}
/** Written in: anything but the 업무 and the 소속, which the page fills in itself. */
const hasContent = (d: Draft) => changed(d, { ...emptyDraft(d.bizId), ownerItem: d.ownerItem, ownerPart: d.ownerPart }).length > 0

/** An id the address gives (?owner=, ?part=), or null. */
const idParam = (v: string | null) => (v !== null && /^\d+$/.test(v) ? Number(v) : null)

/**
 * /write and /write/:id: one 현업 요구사항 written on a page of its own, with the live requirements like it beside the
 * editor. After its first save the page moves itself to /write/:id, and that is still the same requirement being written;
 * 새 요구사항 쓰기 starts another.
 */
export function ComposePage() {
  const { id } = useParams()
  const navigate = useNavigate()
  const entry = useLocation().key
  const routeId = id === undefined ? null : Number(id)
  const [adopted, setAdopted] = useState<{ id: number; key: string } | null>(null)
  const [round, setRound] = useState(0)
  const key = adopted?.id === routeId ? adopted.key : `${routeId ?? 'new'}:${round}`
  useEffect(() => {
    const left = routeId === null ? takeLeft(entry) : null
    if (left !== null) navigate(`/write/${left}`, { replace: true })
  }, [routeId, entry, navigate])
  return (
    <Composer key={key} openedId={routeId} entry={entry}
      onCreated={(newId) => {
        setAdopted({ id: newId, key })
        navigate(`/write/${newId}`, { replace: true })
      }}
      onNew={() => {
        setAdopted(null)
        setRound((r) => r + 1)
        navigate('/write')
      }} />
  )
}

/** 칸 설명: what to write in the field above, under its input. */
function Caption({ id, text }: { id: string; text: string }) {
  return text ? <span className="fhelp" id={id}>{text}</span> : null
}

function Composer({ openedId, entry, onCreated, onNew }: {
  openedId: number | null
  /** The history entry it is written in. */
  entry: string
  onCreated: (id: number) => void
  onNew: () => void
}) {
  const { user } = useAuth()
  const notify = useNotify()
  const { project, bizList, bizId: chosenBiz } = useBiz()
  const navigate = useNavigate()
  const projectId = project?.id
  const [opened] = useState(openedId)
  const [phase, setPhase] = useState<'loading' | 'writing' | 'submitted'>(opened === null ? 'writing' : 'loading')
  const b = useVariant() === 'B'
  // B: 요청 쓰기 from a 화면 or 업무 규칙 starts under it (and the component picked there)
  const [params] = useSearchParams()
  const [draft, setDraft] = useState<Draft>(() => {
    const owner = opened === null ? idParam(params.get('owner')) : null
    return { ...emptyDraft(null), ownerItem: owner, ownerPart: owner === null ? null : idParam(params.get('part')) }
  })
  const draftRef = useRef(draft)
  const [savedDraft, setSavedDraft] = useState<Draft>(draft)
  const [itemId, setItemId] = useState<number | null>(opened)
  const [code, setCode] = useState<string | null>(null)
  const [template, setTemplate] = useState<ResolvedTemplate | null>(null)
  const [meta, setMeta] = useState<Meta | null>(null)
  const [busy, setBusy] = useState<'submit' | null>(null)
  const [autosaving, setAutosaving] = useState(false)
  // The draft a save was refused for: not tried again until something else is written.
  const [refused, setRefused] = useState<Draft | null>(null)
  const [savedAt, setSavedAt] = useState<string | null>(null)
  const [errors, setErrors] = useState<string[]>([])
  const [lacking, setLacking] = useState<string[]>([])
  const [uploading, setUploading] = useState(0)
  const [filesUp, setFilesUp] = useState(0)
  const filesRef = useRef<ComposeFilesHandle>(null)
  const [open, setOpen] = useState<SimilarItem | null>(null)
  const loaded = useRef<{ itemId: number | null; saved: Draft }>({ itemId: opened, saved: draft })
  const saver = useRef<DraftSaver | null>(null)
  const mounted = useRef(true)

  const update = (patch: Partial<Draft>) => {
    draftRef.current = { ...draftRef.current, ...patch }
    setDraft(draftRef.current)
  }
  const saverOf = (): DraftSaver | null => {
    if (!saver.current && projectId !== undefined) saver.current = new DraftSaver(projectId, loaded.current.itemId, loaded.current.saved)
    return saver.current
  }

  useEffect(() => {
    loadMeta().then(setMeta, () => {})
  }, [])

  // The 소속's code and name, for its picker.
  const [owner, setOwner] = useState<OwnerRef | null>(null)
  useEffect(() => {
    if (!b || projectId === undefined || draft.ownerItem === null || owner?.id === draft.ownerItem) return
    let live = true
    ownerApi.ref(projectId, draft.ownerItem).then((r) => live && setOwner(r), () => {})
    return () => {
      live = false
    }
  }, [b, projectId, draft.ownerItem, owner?.id])

  useEffect(() => {
    if (opened === null || !user) return
    let live = true
    api.get<ItemDto>(`/api/items/${opened}`).then((it) => {
      if (!live) return
      if (!canResume(user, it)) {
        navigate(`/items/${opened}`, { replace: true })
        return
      }
      const d = draftOf(it)
      loaded.current = { itemId: it.id, saved: d }
      draftRef.current = d
      setDraft(d)
      setSavedDraft(d)
      setCode(it.code)
      setPhase('writing')
    }, (e) => live && setErrors([errorText(e)]))
    return () => {
      live = false
    }
  }, [opened, user, navigate])

  // A new one starts in the 업무 picked above the lists, else the user's own first.
  const defaultBiz = chosenBiz ?? user?.bizIds.find((b) => bizList.some((x) => x.id === b)) ?? null
  useEffect(() => {
    if (opened === null && loaded.current.itemId === null && saver.current?.itemId == null && draftRef.current.bizId === null && defaultBiz !== null) {
      update({ bizId: defaultBiz })
    }
  }, [opened, defaultBiz])

  useEffect(() => {
    if (projectId === undefined) return
    let live = true
    api.get<ResolvedTemplate>(`/api/projects/${projectId}/templates/${TYPE}?biz=${draft.bizId ?? ''}`).then((t) => live && setTemplate(t), () => {})
    return () => {
      live = false
    }
  }, [projectId, draft.bizId])

  const created = itemId !== null
  const dirty = phase === 'writing' && (created ? changed(draft, savedDraft).length > 0 : hasContent(draft))

  // Leaving keeps what was written: a requirement started and not yet saved is saved as it is, at 작성중, and says so.
  const leave = useRef(() => {})
  leave.current = () => {
    const s = dirty ? saverOf() : null
    if (!s) return
    const wasNew = s.itemId === null
    s.save(draftRef.current).then((r) => {
      if (!r.ok || s.itemId === null) return
      if (wasNew) rememberLeft(entry, s.itemId)
      notify(LEFT_NOTE)
    }, () => {})
  }
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      leave.current()
    }
  }, [])
  useEffect(() => {
    if (!dirty) return
    const warn = (e: BeforeUnloadEvent) => e.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])

  const query = useMemo(() => similarQuery(draft), [draft])
  const similar = useSimilar(phase === 'writing' ? projectId : undefined, query, itemId)

  const save = async (): Promise<boolean> => {
    const s = saverOf()
    if (!s) return false
    const wasNew = s.itemId === null
    try {
      const r = await s.save(draftRef.current)
      if (!mounted.current) return r.ok
      setSavedDraft(s.saved)
      setErrors(r.errors)
      if (r.item) setCode(r.item.code)
      if (s.itemId !== null) {
        setItemId(s.itemId)
        if (wasNew) onCreated(s.itemId)
      }
      if (r.ok) setSavedAt(new Date().toISOString())
      return r.ok
    } catch (e) {
      if (mounted.current) setErrors([errorText(e)])
      return false
    }
  }

  // Saves itself a moment after typing stops. 제출 saves too, after this one (DraftSaver keeps them in order).
  useEffect(() => {
    if (!dirty || busy !== null || uploading > 0 || draft === refused) return
    const t = window.setTimeout(() => {
      setAutosaving(true)
      const at = draftRef.current
      void save().then((ok) => {
        if (!mounted.current) return
        setAutosaving(false)
        setRefused(ok ? null : at)
      })
    }, AUTOSAVE_MS)
    return () => window.clearTimeout(t)
  }, [draft, dirty, busy, uploading, refused])

  // The server decides what 제출 needs (req.flow.Flow.blanks); its refusal names the empty parts, marked here until filled.
  const onSubmit = async () => {
    setBusy('submit')
    setLacking([])
    try {
      if (!(await save())) return
      await api.post(`/api/items/${saverOf()!.itemId}/flow`, { action: 'SUBMIT', text: null, seenStatus: DRAFT_STATUS, seenVersion: null })
      setPhase('submitted')
    } catch (e) {
      const empty = e instanceof ApiError && Array.isArray(e.extra.missing) ? (e.extra.missing as string[]) : []
      setLacking(empty)
      setErrors([errorText(e) + (empty.some((a) => !partAt(a)) ? '. 상세에서 채우세요.' : '')])
    } finally {
      setBusy(null)
    }
  }

  // The first picture or file needs the requirement to exist: it goes up as one of its files.
  const saved = async (what: string): Promise<number> => {
    const s = saverOf()
    if (!s || (s.itemId === null && !(await save()))) throw new ApiError(0, 'NOT_SAVED', `저장하지 못해 ${what} 넣을 수 없습니다.`)
    return s.itemId!
  }
  const upload = async (file: File) => (await attachmentApi.toItem(await saved('그림을'), file)).id

  if (!user || projectId === undefined || (phase === 'loading' && errors.length === 0)) return <Loading className="page" />
  if (opened === null && !canWrite(user)) return <ErrorNote className="page">요구사항을 쓸 권한이 없습니다.</ErrorNote>
  if (phase === 'loading') return <ErrorNote className="page">{errors.join(' ')}</ErrorNote>

  const flagged = (key: DraftKey) => {
    const p = PARTS.find((x) => x.key === key)!
    return lacking.includes(p.address) && p.wire(draft) === null
  }
  const caption = (key: DraftKey) => helpOf(key, template)
  const mark = (key: DraftKey) => required(key, template) && <span className="req" aria-hidden="true"> *</span>
  const bizChoices = bizList.filter((b) => b.id === draft.bizId || canCreate(user, TYPE, b.id))
  const status = refused !== null && draft === refused ? '저장하지 못했습니다'
    : autosaving || dirty ? '저장 중…' : savedAt ? `저장됨 · ${seoulText(savedAt).slice(11)}` : created ? '저장됨' : ''

  return (
    <div className="page writer">
      <section className="wmain" aria-label={b ? '요청 쓰기' : '요구사항 쓰기'}>
        <header className="whead">
          <h2>{b ? '요청 쓰기' : '요구사항 쓰기'}</h2>
          {code && phase === 'writing' && <><span className="tcode">{code}</span><span className="tstatus">{DRAFT_STATUS}</span></>}
          <div className="grow" />
          {created && phase === 'writing' && <Link className="btn ghost sm" to={`/items/${itemId}`} title="첨부, 댓글, 연결은 상세에서 봅니다">상세에서 보기</Link>}
        </header>
        {phase === 'submitted' ? (
          <section className="wdone" aria-label="제출 완료">
            <p><b>제출했습니다.</b> BA가 분석합니다. 확인요청이 오면 내 할 일에 나타납니다.</p>
            <p className="meta"><span className="tcode">{code}</span> {draft.name}</p>
            <div className="wactions">
              <button type="button" className="btn primary" onClick={onNew}>{b ? '새 요청 쓰기' : '새 요구사항 쓰기'}</button>
              <Link className="btn" to={`/items/${itemId}`}>상세 보기</Link>
              <Link className="btn ghost" to="/">내 할 일</Link>
            </div>
          </section>
        ) : (
          <div className="wform">
            {b && (
              <div className="wfield wowner">
                <span className="ilabel">소속</span>
                <OwnerPick projectId={projectId} value={draft.ownerItem === null ? null : owner}
                  onChange={(o) => {
                    setOwner(o)
                    update({ ownerItem: o?.id ?? null, ownerPart: null })
                  }} />
                <span className="fhelp">어느 화면이나 규칙에 대한 요청인가요? 모르면 비워 두세요.</span>
              </div>
            )}
            <label className="wfield">
              <span className="ilabel">요구사항 이름{mark('name')}</span>
              <input className="inp" value={draft.name} placeholder="한 줄로, 바라는 것을 적으세요" onChange={(e) => update({ name: e.target.value })}
                aria-invalid={flagged('name') || undefined} />
            </label>
            <div className="wrow">
              <label className={flagged('bizId') ? 'wfield rejected' : 'wfield'}>
                <span className="ilabel">업무{mark('bizId')}</span>
                <select className="sel" value={draft.bizId ?? ''} aria-invalid={flagged('bizId') || undefined} aria-required={required('bizId', template)}
                  onChange={(e) => update({ bizId: e.target.value === '' ? null : Number(e.target.value) })}>
                  {draft.bizId === null && <option value="">업무 선택</option>}
                  {bizChoices.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                </select>
              </label>
              {shows('dept', template) && (
                <div className={flagged('dept') ? 'wfield rejected' : 'wfield'}>
                  <label className="ilabel" htmlFor="w-dept">요청 부서{mark('dept')}</label>
                  <input id="w-dept" className="inp" value={draft.dept} onChange={(e) => update({ dept: e.target.value })} aria-invalid={flagged('dept') || undefined}
                    aria-describedby={caption('dept') ? 'whelp-dept' : undefined} />
                  <Caption id="whelp-dept" text={caption('dept')} />
                </div>
              )}
              {shows('date', template) && (
                <div className={flagged('date') ? 'wfield rejected' : 'wfield'}>
                  <label className="ilabel" htmlFor="w-date">희망 일자{mark('date')}</label>
                  <input id="w-date" className="inp" type="date" value={draft.date} onChange={(e) => update({ date: e.target.value })} aria-invalid={flagged('date') || undefined}
                    aria-describedby={caption('date') ? 'whelp-date' : undefined} />
                  <Caption id="whelp-date" text={caption('date')} />
                </div>
              )}
            </div>
            <div className={flagged('body') ? 'wfield wbody rejected' : 'wfield wbody'}>
              <span className="ilabel">요구 내용{mark('body')}</span>
              <RichBody doc={draft.body} text={query.text} label="요구 내용" editable placeholder={BODY_PLACEHOLDER} upload={upload} onChange={(doc) => update({ body: doc })}
                onUploading={setUploading} onError={(t) => setErrors([t])} onFiles={(f) => filesRef.current?.add(f)} />
              <Caption id="whelp-body" text={caption('body')} />
            </div>
            <ComposeFiles ref={filesRef} projectId={projectId} itemId={itemId} me={user.id} ensure={() => saved('파일을')} onBusy={setFilesUp} />
          </div>
        )}
        {/* below the form that scrolls, so 제출 is on screen however long the text (13) */}
        {phase !== 'submitted' && errors.length > 0 && <ErrorNote>{errors.join(' ')}</ErrorNote>}
        {phase !== 'submitted' && (
          <div className="wactions wfoot">
            <span className="meta grow" role="status">{status}</span>
            <button type="button" className="btn primary" disabled={busy !== null || uploading > 0 || filesUp > 0} onClick={() => void onSubmit()}>
              {busy === 'submit' ? '제출 중…' : '제출'}
            </button>
          </div>
        )}
      </section>
      {phase === 'writing' && (open && meta
        ? <ItemDrawer key={open.id} projectId={projectId} itemId={open.id} type={open.type} meta={meta} onClose={() => setOpen(null)} />
        : <SimilarList items={similar} meta={meta} bizList={bizList} onOpen={setOpen} />)}
    </div>
  )
}
