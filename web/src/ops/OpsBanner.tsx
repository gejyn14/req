import { useEffect, useState } from 'react'
import { TriangleAlert, X } from 'lucide-react'
import { api } from '../api/http'

/** A problem the VM's watcher found (req.ops.OpsStatusFile): the disk, the backups, the certificate, a stopped unit. */
export interface OpsProblem {
  check: string
  level: 'warn' | 'crit'
  message: string
  since: number | null
}

/** GET /api/admin/ops-status. */
export interface OpsStatus {
  watched: boolean
  checkedAt: number | null
  stale: boolean
  problems: OpsProblem[]
}

/** The watcher runs every 5 minutes; the banner reads its file as often. */
export const OPS_POLL_MS = 5 * 60_000
const CLOSED_KEY = 'req.opsBanner.closed'

/** The problems' marks: closing the banner hides these, and a new problem or a changed level shows it again. */
const signature = (ps: OpsProblem[]) => ps.map((p) => `${p.check}:${p.level}`).join(',')

function readClosed(): string | null {
  try {
    return sessionStorage.getItem(CLOSED_KEY)
  } catch {
    return null
  }
}

/**
 * 서버 점검: the watcher's open problems, over every page, for admins only (the shell renders it for ADMIN). Admins
 * sign in often, and the site may have no mail relay for the watcher's alerts.
 */
export function OpsBanner() {
  const [status, setStatus] = useState<OpsStatus | null>(null)
  const [closed, setClosed] = useState<string | null>(readClosed)
  useEffect(() => {
    let alive = true
    const load = () => api.get<OpsStatus>('/api/admin/ops-status').then((s) => { if (alive) setStatus(s) }, () => {})
    void load()
    const timer = window.setInterval(() => void load(), OPS_POLL_MS)
    return () => {
      alive = false
      window.clearInterval(timer)
    }
  }, [])
  const problems = status?.problems ?? []
  const sig = signature(problems)
  if (problems.length === 0 || closed === sig) return null
  const crit = problems.some((p) => p.level === 'crit')
  const close = () => {
    setClosed(sig)
    try {
      sessionStorage.setItem(CLOSED_KEY, sig)
    } catch {
      // private mode: closed for this page only
    }
  }
  return (
    <div className={crit ? 'opsbanner crit' : 'opsbanner'} role="alert">
      <TriangleAlert aria-hidden />
      <div className="opsbody">
        <strong>서버 점검</strong>
        <ul>
          {problems.map((p) => (
            <li key={p.check}><span className="opslevel">{p.level === 'crit' ? '심각' : '경고'}</span> {p.message}</li>
          ))}
        </ul>
        <span className="opshint">VM 에서 req-status 로 자세히 봅니다. 관리자에게만 보입니다.</span>
      </div>
      <button type="button" className="btn ghost sm" onClick={close} title="문제가 바뀔 때까지 닫기"><X />닫기</button>
    </div>
  )
}
