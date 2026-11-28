import { useEffect, useState } from 'react'
import { ApiError } from '../api/http'
import { useAuth } from '../auth/AuthContext'
import { useBiz } from '../biz/BizContext'
import { HelpMark } from '../help/HelpLink'
import { platform } from '../platform'
import { seoulText } from '../time'
import { ErrorNote, Loading } from '../ui/State'
import { analysisApi, type AnalysisRun, type SummaryKey } from './api'
import { readAnalysis, uploadBody } from './read'
import './analysis.css'

const STATES: Record<AnalysisRun['state'], string> = {
  INVALID: '오류', QUEUED: '기다리는 중', RUNNING: '가져오는 중', DONE: '완료', FAILED: '중단',
}
const PHASES: Record<string, string> = { items: '항목', links: '연결', documents: '문서', deletions: '없어진 항목' }
const SUMMARY: [SummaryKey, string][] = [
  ['created', '새로 만듦'], ['updated', '바꿈'], ['proposed', '제안'], ['deletions', '삭제 제안'], ['unchanged', '그대로'], ['links', '연결'],
  ['documents', '문서'],
  ['versions', '이름 붙은 버전'],
]
const POLL_MS = 1000

const errorText = (e: unknown) => (e instanceof ApiError ? e.message : '요청을 처리하지 못했습니다. 잠시 뒤 다시 해 보세요.')
const going = (r: AnalysisRun) => r.state === 'QUEUED' || r.state === 'RUNNING'

/**
 * /analysis: 현행 분석 가져오기. A file another tool wrote (docs/import/analysis.md; its essentials in 도움말) is read here, checked whole by the
 * server, and written in the background while this page shows how far it is. Nothing is written when the check finds a
 * problem: the page lists each with its file, item and field, and 오류 목록 받기 gives them all. A run stopped part way
 * goes on from where it stopped with 이어서 하기. ADMIN, or a BA (each item only in 업무 they are a BA of).
 */
export function AnalysisPage() {
  const { user } = useAuth()
  const { project } = useBiz()
  const projectId = project?.id
  const [runs, setRuns] = useState<AnalysisRun[] | null>(null)
  const [shown, setShown] = useState<AnalysisRun | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  const may = user?.role === 'ADMIN' || user?.role === 'BA'

  useEffect(() => {
    if (projectId === undefined || !may) return
    let live = true
    analysisApi.runs(projectId).then((l) => live && setRuns(l), (e) => live && setError(errorText(e)))
    return () => {
      live = false
    }
  }, [projectId, may, tick])

  // A run being written: its progress once a second until it ends.
  const pollId = shown && going(shown) ? shown.id : null
  useEffect(() => {
    if (pollId === null) return
    let live = true
    let timer: ReturnType<typeof setTimeout>
    const poll = () => {
      analysisApi.run(pollId).then((r) => {
        if (!live) return
        setShown(r)
        if (going(r)) timer = setTimeout(poll, POLL_MS)
        else setTick((n) => n + 1)
      }, () => {
        if (live) timer = setTimeout(poll, POLL_MS * 3)
      })
    }
    timer = setTimeout(poll, POLL_MS)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [pollId])

  const upload = async (file: File) => {
    if (projectId === undefined) return
    setError(null)
    try {
      setBusy('파일을 읽는 중…')
      const up = await readAnalysis(file)
      setBusy('보내는 중…')
      const run = await analysisApi.upload(projectId, await uploadBody(up))
      setShown(run)
      setTick((n) => n + 1)
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(null)
    }
  }

  const act = async (p: Promise<AnalysisRun | Blob>, fileName?: string) => {
    setError(null)
    try {
      const r = await p
      if (r instanceof Blob) await platform.saveFile(fileName ?? '오류 목록.xlsx', r)
      else setShown(r)
    } catch (e) {
      setError(errorText(e))
    }
  }

  if (!may) {
    return (
      <section className="page analysispage" aria-label="현행 분석 가져오기">
        <h2>현행 분석 가져오기</h2>
        <p className="meta">현행 분석은 관리자나 BA가 가져옵니다.</p>
      </section>
    )
  }
  return (
    <section className="page analysispage" aria-label="현행 분석 가져오기">
      <header className="listhead">
        <h2>현행 분석 가져오기</h2>
      </header>
      <div className="card arun">
        <p>
          다른 도구가 쓴 현행 분석 파일(JSON, 또는 JSON과 .md 파일을 묶은 ZIP)을 가져옵니다. 파일 전체를 먼저 점검합니다. 문제가 하나라도
          있으면 아무것도 쓰지 않고 어디가 틀렸는지 보여 줍니다.
        </p>
        <p className="meta">
          가져온 항목에는 AI 작성 · 검토 전 표시가 붙습니다. 같은 파일을 다시 가져오면 아무것도 바뀌지 않습니다. 내용이 바뀐 파일을 가져오면 검토하지
          않았고 사람이 고치지 않은 칸만 바뀝니다. 나머지는 제안으로 남습니다. 파일 형식은 도움말에 있습니다. <HelpMark at="analysis-format" what="파일 형식" />
        </p>
        <div className="apick">
          <label className="btn primary">
            파일 고르기
            <input type="file" accept=".json,.zip,application/json,application/zip" hidden disabled={busy !== null} onChange={(e) => {
              const file = e.target.files?.[0]
              e.target.value = ''
              if (file) void upload(file)
            }} />
          </label>
          {busy && <span className="meta" role="status">{busy}</span>}
        </div>
        {error && <ErrorNote>{error}</ErrorNote>}
      </div>
      {shown && <RunCard run={shown} onResume={() => void act(analysisApi.resume(shown.id))}
        onErrors={() => void act(analysisApi.errors(shown.id), `${shown.fileName} 오류 목록.xlsx`)} />}
      <h3>지난 가져오기</h3>
      {runs === null ? <Loading /> : runs.length === 0 ? <p className="meta">아직 가져온 적이 없습니다.</p> : (
        <table className="tbl" aria-label="지난 가져오기">
          <thead>
            <tr><th scope="col">시작</th><th scope="col">이름</th><th scope="col">파일</th><th scope="col">가져온 사람</th><th scope="col">상태</th></tr>
          </thead>
          <tbody>
            {runs.map((r) => (
              <tr key={r.id}>
                <td>{seoulText(r.startedAt)}</td>
                <td><button type="button" className="linkbtn" onClick={() => setShown(r)}>{r.label}</button></td>
                <td>{r.fileName}</td>
                <td>{r.userName}</td>
                <td className={`state-${r.state}`}>{STATES[r.state]}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  )
}

export function RunCard({ run, onResume, onErrors }: { run: AnalysisRun; onResume: () => void; onErrors: () => void }) {
  const progressId = `arun-${run.id}`
  return (
    <div className="card arun" role="region" aria-label="가져오기 결과">
      <div className="arunhead">
        <h3>{run.label}</h3>
        <span className="meta">{run.fileName} · {run.userName} · {seoulText(run.startedAt)}</span>
        <b className={`state-${run.state}`} role="status">{STATES[run.state]}</b>
      </div>
      {going(run) && (
        <>
          <label htmlFor={progressId} className="meta">
            {PHASES[run.phase] ?? '준비'} {run.done.toLocaleString('ko-KR')} / {run.total.toLocaleString('ko-KR')}
          </label>
          {run.total > 0 ? <progress id={progressId} max={run.total} value={run.done} /> : <progress id={progressId} />}
          <p className="meta">다른 화면으로 가도 계속 가져옵니다. 다시 열면 여기서 볼 수 있습니다.</p>
        </>
      )}
      {run.summary && (
        <ul className="asummary" aria-label="요약">
          {SUMMARY.map(([k, name]) => <li key={k}>{name} <b>{(run.summary?.[k] ?? 0).toLocaleString('ko-KR')}</b></li>)}
          <li>경고 <b>{(run.summary.warnings?.length ?? 0).toLocaleString('ko-KR')}</b></li>
        </ul>
      )}
      {!!run.summary?.warnings?.length && (
        <ul className="awarn" aria-label="경고">
          {run.summary.warnings.map((w, i) => <li key={i}>{w}</li>)}
        </ul>
      )}
      {run.state === 'FAILED' && (
        <>
          <ErrorNote>
            {run.error ?? '가져오다 멈췄습니다.'} {PHASES[run.phase] ?? ''} {run.done.toLocaleString('ko-KR')}건까지 썼습니다. 반쯤 쓴 묶음은 없습니다.
          </ErrorNote>
          <div><button type="button" className="btn primary" onClick={onResume}>이어서 하기</button></div>
        </>
      )}
      {run.state === 'INVALID' && (
        <>
          <ErrorNote>문제 {run.problems.length.toLocaleString('ko-KR')}건{run.problems.length >= 200 ? ' 이상' : ''}이 있어 아무것도 쓰지 않았습니다. 고친 파일을 다시 가져오세요.</ErrorNote>
          <div><button type="button" className="btn" onClick={onErrors}>오류 목록 받기</button></div>
          <div className="aproblems">
            <table className="tbl" aria-label="문제">
              <thead><tr><th scope="col">파일</th><th scope="col">항목</th><th scope="col">칸</th><th scope="col">오류</th></tr></thead>
              <tbody>
                {run.problems.map((p, i) => (
                  <tr key={i}><td>{p.file}</td><td>{p.item}</td><td>{p.field}</td><td>{p.message}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  )
}
