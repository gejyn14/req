import { useCallback, useEffect, useState, type ChangeEvent, type FormEvent } from 'react'
import { Navigate } from 'react-router'
import { ApiError, api } from '../../api/http'
import { ROLES, type AdminUser, type CreatedUser, type Role } from '../../api/types'
import { useAuth } from '../../auth/AuthContext'
import { useBiz } from '../../biz/BizContext'
import { indented } from '../../biz/tree'
import { ConfirmDialog } from '../../ui/Dialog'
import { toTsv } from '../../grid/tsv'
import { can, canManageAccount, rolesFor } from '../../permissions'
import { forgetUsers } from '../../lookups'
import { platform } from '../../platform'
import { ErrorNote } from '../../ui/State'
import { SignupRequests } from './SignupRequests'
import { matchesUser, ro } from './userSearch'

/** An account made, or a password reset, on this visit: kept to hand over until the page is left (F44). */
interface Made {
  login: string
  name: string
  biz: string
  temp: string
}

const roleLabel = (r: Role) => ROLES.find((x) => x.value === r)?.label ?? r

export function UsersPage() {
  const { user: me, refresh } = useAuth()
  // 화면 A/B is the 관리자's to set, their own included
  const ab = me?.role === 'ADMIN'
  const { bizList } = useBiz()
  const [users, setUsers] = useState<AdminUser[]>([])
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [form, setForm] = useState({ login: '', displayName: '', department: '', role: 'BA' as Role, bizId: '' })
  const [made, setMade] = useState<Made[]>([])
  const [copied, setCopied] = useState('')
  const [q, setQ] = useState('')
  const [asking, setAsking] = useState<{ u: AdminUser; role: Role } | null>(null)

  const load = useCallback(async () => {
    try {
      setUsers(await api.get<AdminUser[]>('/api/admin/users'))
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '목록을 불러오지 못했습니다. 새로 고쳐 보세요.')
    }
  }, [])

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

  const create = (e: FormEvent) => {
    e.preventDefault()
    const { bizId, ...body } = form
    const biz = bizList.find((b) => String(b.id) === bizId)
    void guard(async () => {
      // the account and its 업무 in one request: a refused 업무 makes no account
      const created = await api.post<CreatedUser>('/api/admin/users', biz ? { ...body, bizIds: [biz.id] } : body)
      forgetUsers()
      setNotice(`${created.login} 계정을 만들었습니다. 임시 비밀번호는 아래 이번에 만든 계정에 있습니다.`)
      setForm({ login: '', displayName: '', department: '', role: form.role, bizId: form.bizId })
      setMade((m) => [...m, { login: created.login, name: created.displayName, biz: biz?.name ?? '', temp: created.tempPassword }])
      await load()
    })
  }

  const patch = (u: AdminUser, change: Partial<Pick<AdminUser, 'role' | 'active'>>) =>
    guard(async () => {
      await api.patch<AdminUser>(`/api/admin/users/${u.id}`, change)
      forgetUsers()
      await load()
    })

  const setVariant = (u: AdminUser, uiVariant: 'A' | 'B') =>
    guard(async () => {
      await api.patch<AdminUser>(`/api/admin/users/${u.id}`, { uiVariant })
      await load()
      if (u.id === me?.id) await refresh()
    })

  const reset = (u: AdminUser) =>
    guard(async () => {
      const r = await api.post<{ tempPassword: string }>(`/api/admin/users/${u.id}/reset-password`)
      setMade((m) => [...m, { login: u.login, name: u.displayName, biz: '', temp: r.tempPassword }])
      setNotice(`${u.login}의 임시 비밀번호를 새로 만들었습니다. 아래 이번에 만든 계정에 있습니다.`)
      await load()
    })

  const copyMade = async () => {
    try {
      await platform.writeClipboardText(toTsv([['아이디', '이름', '업무', '임시 비밀번호'], ...made.map((m) => [m.login, m.name, m.biz, m.temp])]))
      setCopied(`${made.length}건을 복사했습니다.`)
    } catch {
      setCopied('복사하지 못했습니다. 브라우저가 클립보드를 막았습니다.')
    }
  }

  const importFile = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    void guard(async () => {
      const result = await api.upload<Blob>('/api/admin/users/import', file)
      forgetUsers()
      await platform.saveFile('사용자-가져오기-결과.xlsx', result)
      setNotice('가져오기를 마쳤습니다. 결과 파일에 임시 비밀번호가 들어 있습니다.')
      await load()
    })
  }

  if (!can(me, 'REGISTER_TEAM')) return <Navigate to="/" replace />
  const shown = q.trim() ? users.filter((u) => matchesUser(u, q)) : users
  const grantable = rolesFor(me)

  return (
    <section className="page">
      <h2>사용자 관리</h2>
      {error && <ErrorNote>{error}</ErrorNote>}
      {notice && <p className="notice" role="status">{notice}</p>}

      <SignupRequests onApproved={(made) => void guard(async () => {
        setNotice(`${made.login} 계정을 만들었습니다. 신청할 때 정한 비밀번호로 바로 로그인할 수 있습니다.`)
        await load()
      })} />

      <form className="inline-form" aria-label="사용자 추가" onSubmit={create}>
        <label className="field">
          <span>아이디</span>
          <input className="inp" value={form.login} autoComplete="off" spellCheck={false}
            onChange={(e) => setForm({ ...form, login: e.target.value })} />
        </label>
        <label className="field">
          <span>이름</span>
          <input className="inp" value={form.displayName} onChange={(e) => setForm({ ...form, displayName: e.target.value })} />
        </label>
        <label className="field">
          <span>부서</span>
          <input className="inp" value={form.department} onChange={(e) => setForm({ ...form, department: e.target.value })} />
        </label>
        <label className="field">
          <span>역할</span>
          <select className="sel" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as Role })}>
            {grantable.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
          </select>
        </label>
        <label className="field">
          <span>업무</span>
          <select className="sel" value={form.bizId} onChange={(e) => setForm({ ...form, bizId: e.target.value })}>
            <option value="">고르지 않음</option>
            {bizList.filter((b) => b.active).map((b) => <option key={b.id} value={b.id}>{indented(bizList, b)}</option>)}
          </select>
        </label>
        <button className="btn primary" type="submit" disabled={!form.login.trim()}>사용자 추가</button>
        <label className="btn">
          엑셀로 가져오기
          <input type="file" accept=".xlsx" hidden onChange={importFile} />
        </label>
      </form>
      <p className="meta">가져오기 파일의 첫 행에는 아이디, 이름, 부서, 역할 열이 있어야 합니다.</p>

      {made.length > 0 && (
        <section className="madeusers" aria-label="이번에 만든 계정 목록">
          <h3>이번에 만든 계정</h3>
          <p className="meta">이 화면을 떠나면 사라집니다. 복사해서 전하세요.</p>
          <table className="tbl" aria-label="이번에 만든 계정">
            <thead><tr><th>아이디</th><th>이름</th><th>업무</th><th>임시 비밀번호</th></tr></thead>
            <tbody>
              {made.map((m, i) => (
                <tr key={`${i}:${m.login}`}>
                  <td className="mono">{m.login}</td>
                  <td>{m.name}</td>
                  <td>{m.biz}</td>
                  <td className="mono">{m.temp}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="iactions">
            <button type="button" className="btn" onClick={() => void copyMade()}>계정과 임시 비밀번호 복사</button>
            {copied && <span className="meta" role="status">{copied}</span>}
          </div>
        </section>
      )}

      <div className="tablebar">
        <input className="inp" type="search" aria-label="사용자 찾기" placeholder="아이디, 이름, 부서로 찾기" value={q}
          autoComplete="off" spellCheck={false} onChange={(e) => setQ(e.target.value)} />
        {q.trim() && <span className="meta">{users.length.toLocaleString()}명 중 {shown.length.toLocaleString()}명</span>}
      </div>
      <div className="tablebox">
        <table className="tbl sticky" aria-label="사용자">
          <thead>
            <tr><th>아이디</th><th>이름</th><th>부서</th><th>역할</th>{ab && <th>화면</th>}<th>사용</th><th>상태</th><th /></tr>
          </thead>
          <tbody>
            {shown.map((u) => {
              // A staff account (관리자, PM) is the 관리자's alone; it shows read-only to a PM, with a note why.
              const mine = canManageAccount(me, u.role)
              const why = mine ? undefined : '관리자와 PM 계정은 관리자만 다룹니다.'
              return (
                <tr key={u.id}>
                  <td className="mono">{u.login}</td>
                  <td>{u.displayName}</td>
                  <td>{u.department}</td>
                  <td>
                    <select className="sel" aria-label={`${u.login} 역할`} value={u.role} disabled={u.id === me?.id || !mine} title={why}
                      onChange={(e) => setAsking({ u, role: e.target.value as Role })}>
                      {(mine ? grantable : ROLES).map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
                    </select>
                  </td>
                  {ab && (
                    <td>
                      <select className="sel" aria-label={`${u.login} 화면 A/B`} value={u.uiVariant ?? 'A'}
                        onChange={(e) => void setVariant(u, e.target.value as 'A' | 'B')}>
                        <option value="A">A</option>
                        <option value="B">B</option>
                      </select>
                    </td>
                  )}
                  <td>
                    <input type="checkbox" aria-label={`${u.login} 사용`} checked={u.active} disabled={u.id === me?.id || !mine} title={why}
                      onChange={(e) => void patch(u, { active: e.target.checked })} />
                  </td>
                  <td className="meta">{u.locked ? '잠김' : u.mustChangePassword ? '비밀번호 변경 대기' : ''}</td>
                  <td>
                    <button className="btn sm" type="button" aria-label={`${u.login} 임시 비밀번호 발급`} disabled={!mine} title={why}
                      onClick={() => void reset(u)}>임시 비밀번호 발급</button>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      {asking && (
        <ConfirmDialog title={`${asking.u.login}의 역할을 바꿀까요?`} submitLabel="바꾸기"
          note={`${roleLabel(asking.u.role)}에서 ${ro(roleLabel(asking.role))} 바꿉니다. 바꾸면 이 사람이 할 수 있는 일이 바로 달라집니다.`}
          onClose={() => setAsking(null)}
          onConfirm={async () => {
            try {
              await api.patch<AdminUser>(`/api/admin/users/${asking.u.id}`, { role: asking.role })
              forgetUsers()
              await load()
              return null
            } catch (e) {
              return e instanceof ApiError ? e.message : '역할을 바꾸지 못했습니다. 잠시 뒤 다시 해 보세요.'
            }
          }} />
      )}
    </section>
  )
}
