import { useCallback, useEffect, useState, type ChangeEvent, type FormEvent } from 'react'
import { ApiError, api } from '../../api/http'
import { ROLES, type AdminUser, type CreatedUser, type Role } from '../../api/types'
import { useAuth } from '../../auth/AuthContext'
import { platform } from '../../platform'

export function UsersPage() {
  const { user: me } = useAuth()
  const [users, setUsers] = useState<AdminUser[]>([])
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [form, setForm] = useState({ login: '', displayName: '', department: '', role: 'BA' as Role })

  const load = useCallback(async () => {
    try {
      setUsers(await api.get<AdminUser[]>('/api/admin/users'))
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '목록을 불러오지 못했습니다.')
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
      setError(e instanceof ApiError ? e.message : '요청을 처리하지 못했습니다.')
    }
  }

  const create = (e: FormEvent) => {
    e.preventDefault()
    void guard(async () => {
      const created = await api.post<CreatedUser>('/api/admin/users', form)
      setNotice(`${created.login} 계정을 만들었습니다. 임시 비밀번호: ${created.tempPassword}`)
      setForm({ login: '', displayName: '', department: '', role: 'BA' })
      await load()
    })
  }

  const patch = (u: AdminUser, change: Partial<Pick<AdminUser, 'role' | 'active'>>) =>
    guard(async () => {
      await api.patch<AdminUser>(`/api/admin/users/${u.id}`, change)
      await load()
    })

  const reset = (u: AdminUser) =>
    guard(async () => {
      const r = await api.post<{ tempPassword: string }>(`/api/admin/users/${u.id}/reset-password`)
      setNotice(`${u.login}의 임시 비밀번호: ${r.tempPassword}`)
      await load()
    })

  const importFile = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    void guard(async () => {
      const result = await api.upload<Blob>('/api/admin/users/import', file)
      await platform.saveFile('사용자-가져오기-결과.xlsx', result)
      setNotice('가져오기를 마쳤습니다. 결과 파일에 임시 비밀번호가 들어 있습니다.')
      await load()
    })
  }

  return (
    <section className="page">
      <h2>사용자 관리</h2>
      {error && <p className="error" role="alert">{error}</p>}
      {notice && <p className="notice" role="status">{notice}</p>}

      <form className="inline-form" onSubmit={create}>
        <label className="field">
          <span>아이디</span>
          <input className="inp" value={form.login} onChange={(e) => setForm({ ...form, login: e.target.value })} />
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
            {ROLES.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
          </select>
        </label>
        <button className="btn primary" type="submit" disabled={!form.login.trim()}>사용자 추가</button>
        <label className="btn">
          엑셀로 가져오기
          <input type="file" accept=".xlsx" hidden onChange={importFile} />
        </label>
      </form>
      <p className="meta">가져오기 파일의 첫 행에는 아이디, 이름, 부서, 역할 열이 있어야 합니다.</p>

      <table className="tbl">
        <thead>
          <tr><th>아이디</th><th>이름</th><th>부서</th><th>역할</th><th>사용</th><th>상태</th><th /></tr>
        </thead>
        <tbody>
          {users.map((u) => (
            <tr key={u.id}>
              <td className="mono">{u.login}</td>
              <td>{u.displayName}</td>
              <td>{u.department}</td>
              <td>
                <select className="sel" aria-label={`${u.login} 역할`} value={u.role} disabled={u.id === me?.id}
                  onChange={(e) => void patch(u, { role: e.target.value as Role })}>
                  {ROLES.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
                </select>
              </td>
              <td>
                <input type="checkbox" aria-label={`${u.login} 사용`} checked={u.active} disabled={u.id === me?.id}
                  onChange={(e) => void patch(u, { active: e.target.checked })} />
              </td>
              <td className="meta">{u.locked ? '잠김' : u.mustChangePassword ? '비밀번호 변경 대기' : ''}</td>
              <td><button className="btn sm" type="button" onClick={() => void reset(u)}>임시 비밀번호 발급</button></td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  )
}
