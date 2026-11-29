import { useEffect, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { ApiError, api } from '../api/http'
import type { ResolvedTemplate } from '../api/types'
import { useAuth } from '../auth/AuthContext'
import { useBiz } from '../biz/BizContext'
import { josa } from '../josa'
import { loadSystems, type SystemRef } from '../lookups'
import { loadMeta, type Meta } from '../meta'
import { useNotify } from '../sync/SyncContext'
import { ErrorNote } from '../ui/State'
import {
  importApi, PRESETS, type ImportPreview, type ImportRequest, type ImportResult, type ImportUpload, type PresetName, type PreviewRow,
  type SavedMapping,
} from './import/api'
import { FileStep } from './import/FileStep'
import { MappingStep } from './import/MappingStep'
import { bizChoices, canImport, importTargets, rowPlace, startRequest, usableDefaults } from './import/model'
import { PreviewStep } from './import/PreviewStep'
import { ResultStep } from './import/ResultStep'
import { SheetStep } from './import/SheetStep'
import { NotFound } from '../ui/NotFound'

type Step = 'file' | 'sheet' | 'mapping' | 'preview' | 'result'

const STEPS: { step: Step; label: string }[] = [
  { step: 'file', label: '파일' },
  { step: 'sheet', label: '시트·머리글' },
  { step: 'mapping', label: '열 매핑' },
  { step: 'preview', label: '미리보기' },
  { step: 'result', label: '반영' },
]

const message = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback)

/**
 * /import?type= — the Excel import wizard for one list: 파일, 시트·머리글, 열 매핑, 미리보기, 반영. The server reads
 * the file and checks every row (req.excel.ImportService); nothing is written before 반영, and 반영 is one batch.
 */
export function ImportPage() {
  const [params] = useSearchParams()
  const type = params.get('type') ?? ''
  const { user } = useAuth()
  const { project, bizList } = useBiz()
  const notify = useNotify()
  const projectId = project?.id

  const [meta, setMeta] = useState<Meta | null>(null)
  const [metaFailed, setMetaFailed] = useState(false)
  useEffect(() => {
    loadMeta().then(setMeta, () => setMetaFailed(true))
  }, [])
  const typeMeta = meta?.itemTypes.find((t) => t.code === type)

  const [step, setStep] = useState<Step>('file')
  /** What runs now, as the mapping says it; null when nothing does. */
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [upload, setUpload] = useState<ImportUpload | null>(null)
  const [request, setRequest] = useState<ImportRequest>(() => startRequest(type))
  const [preview, setPreview] = useState<ImportPreview | null>(null)
  const [result, setResult] = useState<ImportResult | null>(null)
  const [saved, setSaved] = useState<SavedMapping[]>([])
  const [systems, setSystems] = useState<SystemRef[]>([])
  const [notices, setNotices] = useState<string[]>([])

  // The fields a column can fill follow the 기본 업무 (a field one 업무 added is offered under that 업무).
  const defaultBiz = typeof request.defaults.biz === 'number' ? request.defaults.biz : null
  const [template, setTemplate] = useState<ResolvedTemplate | null>(null)
  useEffect(() => {
    if (projectId === undefined || !typeMeta) return
    let live = true
    api.get<ResolvedTemplate>(`/api/projects/${projectId}/templates/${typeMeta.code}?biz=${defaultBiz ?? ''}`)
      .then((t) => live && setTemplate(t), (e) => live && setError(message(e, '템플릿을 불러오지 못했습니다. 새로 고쳐 보세요.')))
    return () => {
      live = false
    }
  }, [projectId, typeMeta, defaultBiz])
  useEffect(() => {
    if (projectId === undefined || !typeMeta) return
    let live = true
    importApi.mappings(projectId, typeMeta.code).then((m) => live && setSaved(m), () => {})
    loadSystems(projectId).then((s) => live && setSystems(s), () => {})
    return () => {
      live = false
    }
  }, [projectId, typeMeta])

  const targets = useMemo(
    () => (meta && template && template.type === type ? importTargets(meta, template, type, defaultBiz) : []),
    [meta, template, type, defaultBiz],
  )
  const labels = useMemo(() => new Map(targets.filter((t) => !t.mark).map((t) => [t.target, t.label])), [targets])

  if (metaFailed) return <ErrorNote>기본 정보를 불러오지 못했습니다. 새로 고쳐 보세요.</ErrorNote>
  if (!meta || !user) return null
  if (!typeMeta) return <NotFound />
  if (!canImport(user, typeMeta)) return <p className="meta">{typeMeta.label} 목록에 가져올 권한이 없습니다.</p>

  const run = async (doing: string, work: () => Promise<void>, fallback: string) => {
    setBusy(doing)
    setError(null)
    try {
      await work()
    } catch (e) {
      setError(message(e, fallback))
    } finally {
      setBusy(null)
    }
  }

  const choices = bizChoices(user, bizList, typeMeta.code)

  /** A saved mapping (picked, or suggested for the upload), less what this user cannot use. */
  const apply = (r: ImportRequest, known: readonly SystemRef[]) => {
    const fit = usableDefaults(r, choices, bizList, known)
    setRequest(fit.request)
    setNotices(fit.notices)
  }

  const doUpload = (file: File) => run('파일을 읽는 중입니다.', async () => {
    if (projectId === undefined) return
    const u = await importApi.upload(projectId, typeMeta.code, file)
    setUpload(u)
    setPreview(null)
    if (u.suggested) {
      apply(u.suggested, await loadSystems(projectId).catch(() => systems))
    } else {
      setRequest(startRequest(typeMeta.code))
      setNotices([])
    }
    setStep('sheet')
  }, '파일을 올리지 못했습니다. 잠시 뒤 다시 해 보세요.')

  const doPreset = (preset: PresetName) => run('형식을 맞추는 중입니다.', async () => {
    if (!upload) return
    setRequest(await importApi.preset(upload.importId, preset, Math.max(request.sheet, 0)))
    setNotices([])
  }, '형식을 적용하지 못했습니다. 잠시 뒤 다시 해 보세요.')

  const doSave = (name: string) => run('매핑을 저장하는 중입니다.', async () => {
    if (!upload || projectId === undefined) return
    await importApi.saveMapping(upload.importId, name, request)
    setSaved(await importApi.mappings(projectId, typeMeta.code))
    notify(`매핑 '${name}'${josa(name, '을/를')} 저장했습니다.`)
  }, '매핑을 저장하지 못했습니다. 잠시 뒤 다시 해 보세요.')

  const doPreview = () => run('미리보기를 만드는 중입니다.', async () => {
    if (!upload) return
    setPreview(await importApi.preview(upload.importId, request))
    setStep('preview')
  }, '미리보기를 만들지 못했습니다. 잠시 뒤 다시 해 보세요.')

  const doCommit = () => run('반영하는 중입니다.', async () => {
    if (!upload) return
    setResult(await importApi.commit(upload.importId, request))
    setStep('result') // the upload is gone on the server; its sheet names still name the rows left out
  }, '반영하지 못했습니다. 잠시 뒤 다시 해 보세요.')

  const again = () => {
    setUpload(null)
    setPreview(null)
    setResult(null)
    setRequest(startRequest(typeMeta.code))
    setNotices([])
    setStep('file')
  }

  const multiSheet = request.sheet < 0 && (upload?.sheets.length ?? 0) > 1
  const place = (r: PreviewRow) => rowPlace(r, upload?.sheets ?? [], multiSheet)
  const at = STEPS.findIndex((s) => s.step === step)
  const presetLabel = PRESETS.find((x) => x.name === request.preset)?.label

  return (
    <section className="page importpage">
      <header className="listhead">
        <h2>{typeMeta.label} 엑셀 가져오기</h2>
        {upload && <span className="meta">{upload.fileName}{presetLabel ? ` · ${presetLabel}` : ''}</span>}
        <div className="grow" />
        <Link className="btn ghost" to={`/lists/${typeMeta.code}`}>목록</Link>
      </header>
      <ol className="isteps" aria-label="단계">
        {STEPS.map((s, i) => (
          <li key={s.step} aria-current={i === at ? 'step' : undefined} className={i < at ? 'done' : undefined}>
            {i + 1}. {s.label}
          </li>
        ))}
      </ol>
      {error && <ErrorNote>{error}</ErrorNote>}

      {step === 'file' && <FileStep busy={busy !== null} onUpload={(f) => void doUpload(f)} />}
      {step === 'sheet' && upload && (
        <SheetStep sheets={upload.sheets} request={request} onChange={setRequest} onBack={() => setStep('file')}
          onNext={() => setStep('mapping')} />
      )}
      {step === 'mapping' && upload && (
        <MappingStep type={typeMeta.code} kind={typeMeta.kind} sheets={upload.sheets} request={request} targets={targets}
          bizChoices={choices} systems={systems} saved={saved} suggestedName={upload.suggestedName} notices={notices}
          busy={busy} onChange={setRequest} onPickSaved={(m) => apply(m.request, systems)} onPreset={(x) => void doPreset(x)}
          onSave={(n) => void doSave(n)} onBack={() => setStep('sheet')} onPreview={() => void doPreview()} />
      )}
      {step === 'preview' && upload && preview && (
        <PreviewStep preview={preview} sheets={upload.sheets} multiSheet={multiSheet} labels={labels} busy={busy !== null}
          onBack={() => setStep('mapping')} onCommit={() => void doCommit()} />
      )}
      {step === 'result' && result && (
        <ResultStep result={result} fileName={upload?.fileName ?? ''} typeCode={typeMeta.code} typeLabel={typeMeta.label} labels={labels}
          place={place} onAgain={again} />
      )}
    </section>
  )
}
