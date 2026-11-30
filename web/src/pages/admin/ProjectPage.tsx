import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { ApiError, api } from '../../api/http'
import type { AdminUser } from '../../api/types'
import { Navigate } from 'react-router'
import { useAuth } from '../../auth/AuthContext'
import { useBiz, type BizItem } from '../../biz/BizContext'
import { can, canManageAccount, canRenameBiz } from '../../permissions'
import { ErrorNote, Loading } from '../../ui/State'
import { HiddenLists } from './HiddenLists'
import { PrintTemplateForm } from './PrintTemplateForm'
import { RemindDays } from './RemindDays'
import { matchesUser } from './userSearch'

interface SystemItem {
  id: number
  name: string
}

/**
 * 업무, 현행 시스템 and each user's 업무 for the current project: 업무 (ADD_BIZ), a team's registration (REGISTER_TEAM), and the
 * project's settings (PROJECT_SETTINGS). A BA sees the 업무 alone.
 */
export function ProjectPage() {
  const { user, refresh } = useAuth()
  const { project, reload: reloadFilter } = useBiz()
  const [biz, setBiz] = useState<BizItem[]>([])
  const [systems, setSystems] = useState<SystemItem[]>([])
  const [users, setUsers] = useState<AdminUser[]>([])
  const [assigned, setAssigned] = useState<Record<number, number[]>>({})
  const [error, setError] = useState('')
  const [bizForm, setBizForm] = useState({ code: '', name: '' })
  const [systemName, setSystemName] = useState('')
  const [q, setQ] = useState('')
  const shown = q.trim() ? users.filter((u) => matchesUser(u, q)) : users
  // 현행 시스템 and who works in which 업무 are a team's registration; one who only makes 업무 (a BA) sees the 업무 alone.
  const team = can(user, 'REGISTER_TEAM')

  const load = useCallback(async () => {
    if (!project) return
    try {
      if (!team) {
        setBiz(await api.get<BizItem[]>(`/api/admin/projects/${project.id}/biz`))
        return
      }
      const [b, s, u] = await Promise.all([
        api.get<BizItem[]>(`/api/admin/projects/${project.id}/biz`),
        api.get<SystemItem[]>(`/api/admin/projects/${project.id}/systems`),
        api.get<AdminUser[]>('/api/admin/users'),
      ])
      setBiz(b)
      setSystems(s)
      setUsers(u)
      setAssigned(await api.get<Record<number, number[]>>(`/api/admin/projects/${project.id}/user-biz`))
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '목록을 불러오지 못했습니다. 새로 고쳐 보세요.')
    }
  }, [project, team])

  useEffect(() => {
    void load()
  }, [load])

  async function guard(action: () => Promise<void>) {
    setError('')
    try {
      await action()
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '요청을 처리하지 못했습니다. 잠시 뒤 다시 해 보세요.')
    }
  }

  if (!can(user, 'ADD_BIZ')) return <Navigate to="/" replace />
  if (!project) return <Loading>프로젝트를 불러오는 중…</Loading>
  const base = `/api/admin/projects/${project.id}`
  // 현행 시스템 and whether a 업무 is in use are the project's; registering a team leaves them to the 관리자.
  const settings = can(user, 'PROJECT_SETTINGS')

  const addBiz = (e: FormEvent) => {
    e.preventDefault()
    void guard(async () => {
      await api.post(`${base}/biz`, bizForm)
      setBizForm({ code: '', name: '' })
      // The server gave a BA the 업무 they made: their session's 업무 take it without signing in again.
      if (!team) await refresh()
      await load()
      await reloadFilter()
    })
  }

  const patchBiz = (b: BizItem, change: Partial<Pick<BizItem, 'name' | 'active'>>) =>
    guard(async () => {
      await api.patch(`${base}/biz/${b.id}`, change)
      await load()
      await reloadFilter()
    })

  const addSystem = (e: FormEvent) => {
    e.preventDefault()
    void guard(async () => {
      await api.post(`${base}/systems`, { name: systemName })
      setSystemName('')
      await load()
    })
  }

  const renameSystem = (s: SystemItem, name: string) => {
    if (!name.trim() || name === s.name) return
    void guard(async () => {
      await api.patch(`${base}/systems/${s.id}`, { name })
      await load()
    })
  }

  const toggleUserBiz = (u: AdminUser, bizId: number, on: boolean) => {
    const current = assigned[u.id] ?? []
    const next = on ? [...current, bizId] : current.filter((x) => x !== bizId)
    void guard(async () => {
      await api.put(`/api/admin/users/${u.id}/biz`, { bizIds: next })
      setAssigned({ ...assigned, [u.id]: next })
    })
  }

  return (
    <section className="page">
      <h2>{project.name} 프로젝트 관리</h2>
      {error && <ErrorNote>{error}</ErrorNote>}

      <h3>업무</h3>
      <form className="inline-form" onSubmit={addBiz}>
        <label className="field">
          <span>코드</span>
          <input className="inp" value={bizForm.code} onChange={(e) => setBizForm({ ...bizForm, code: e.target.value })} />
        </label>
        <label className="field">
          <span>이름</span>
          <input className="inp" value={bizForm.name} onChange={(e) => setBizForm({ ...bizForm, name: e.target.value })} />
        </label>
        <button className="btn primary" type="submit" disabled={!bizForm.code.trim() || !bizForm.name.trim()}>업무 추가</button>
      </form>
      <table className="tbl" aria-label="업무">
        <thead><tr><th>순서</th><th>코드</th><th>이름</th><th>사용</th></tr></thead>
        <tbody>
          {biz.map((b, i) => (
            <tr key={b.id}>
              <td className="meta">{i + 1}</td>
              <td className="mono">{b.code}</td>
              <td>
                {canRenameBiz(user, b.id) ? (
                  <input className="inp" aria-label={`${b.code} 이름`} defaultValue={b.name}
                    onBlur={(e) => { if (e.target.value.trim() && e.target.value !== b.name) void patchBiz(b, { name: e.target.value }) }} />
                ) : b.name}
              </td>
              <td>
                <input type="checkbox" aria-label={`${b.code} 사용`} checked={b.active} disabled={!settings}
                  title={settings ? undefined : '업무 사용 여부는 관리자가 정합니다.'}
                  onChange={(e) => void patchBiz(b, { active: e.target.checked })} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      {team && (<>
        <h3>현행 시스템</h3>
        {settings ? (
          <form className="inline-form" onSubmit={addSystem}>
            <label className="field">
              <span>이름</span>
              <input className="inp" value={systemName} onChange={(e) => setSystemName(e.target.value)} />
            </label>
            <button className="btn primary" type="submit" disabled={!systemName.trim()}>시스템 추가</button>
          </form>
        ) : <p className="meta">현행 시스템은 관리자가 정합니다.</p>}
        <table className="tbl" aria-label="현행 시스템">
          <thead><tr><th>순서</th><th>이름</th></tr></thead>
          <tbody>
            {systems.map((s, i) => (
              <tr key={s.id}>
                <td className="meta">{i + 1}</td>
                <td>
                  {settings ? (
                    <input className="inp" aria-label={`현행 시스템 ${s.name}`} defaultValue={s.name}
                      onBlur={(e) => renameSystem(s, e.target.value)} />
                  ) : s.name}
                </td>
              </tr>
            ))}
          </tbody>
        </table>

        {settings && <HiddenLists />}
        {settings && <RemindDays />}

        {settings && <PrintTemplateForm projectId={project.id} projectName={project.name} />}

        <h3>사용자별 업무</h3>
        <div className="tablebar">
          <input className="inp" type="search" aria-label="사용자별 업무에서 찾기" placeholder="아이디, 이름, 부서로 찾기" value={q}
            autoComplete="off" spellCheck={false} onChange={(e) => setQ(e.target.value)} />
          {q.trim() && <span className="meta">{users.length.toLocaleString()}명 중 {shown.length.toLocaleString()}명</span>}
        </div>
        <div className="tablebox">
          <table className="tbl sticky" aria-label="사용자별 업무">
            <thead>
              <tr><th className="stickcol">사용자</th><th>역할</th>{biz.map((b) => <th key={b.id}>{b.name}</th>)}</tr>
            </thead>
            <tbody>
              {shown.map((u) => (
                <tr key={u.id}>
                  <td className="stickcol"><span className="mono">{u.login}</span> {u.displayName}</td>
                  <td>{u.roleLabel}</td>
                  {biz.map((b) => (
                    <td key={b.id}>
                      <input type="checkbox" aria-label={`${u.login} ${b.name}`} disabled={!canManageAccount(user, u.role)}
                        checked={(assigned[u.id] ?? []).includes(b.id)}
                        onChange={(e) => toggleUserBiz(u, b.id, e.target.checked)} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </>)}
    </section>
  )
}
