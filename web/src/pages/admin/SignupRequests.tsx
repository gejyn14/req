import { useCallback, useEffect, useState } from 'react'
import { ApiError, api } from '../../api/http'
import type { AdminUser, Role, SignupRequest } from '../../api/types'
import { useAuth } from '../../auth/AuthContext'
import { useBiz } from '../../biz/BizContext'
import { forgetUsers } from '../../lookups'
import { canManageAccount, rolesFor } from '../../permissions'
import { seoulText } from '../../time'
import { ConfirmDialog, FormDialog } from '../../ui/Dialog'
import { ErrorNote, Loading } from '../../ui/State'

const message = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback)

/**
 * 사용자 관리 → 가입 신청: the 회원 가입 requests waiting. 승인 makes the account with the role and 업무 chosen here and the
 * password the person chose; 거절 deletes the request. Each is for whoever may create an account of that role, as 사용자 추가.
 */
export function SignupRequests({ onApproved }: { onApproved: (made: AdminUser) => void }) {
  const { user: me } = useAuth()
  const [rows, setRows] = useState<SignupRequest[] | null>(null)
  const [error, setError] = useState('')
  const [approving, setApproving] = useState<SignupRequest | null>(null)
  const [rejecting, setRejecting] = useState<SignupRequest | null>(null)

  const load = useCallback(async () => {
    try {
      setRows(await api.get<SignupRequest[]>('/api/admin/signups'))
      setError('')
    } catch (e) {
      setError(message(e, '가입 신청을 불러오지 못했습니다. 새로 고쳐 보세요.'))
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  return (
    <section className="signups" aria-labelledby="signups-title">
      <h3 id="signups-title">가입 신청{rows && rows.length > 0 ? ` ${rows.length}건` : ''}</h3>
      {error && <ErrorNote>{error}</ErrorNote>}
      {rows === null ? (!error && <Loading>가입 신청을 불러오는 중…</Loading>) : rows.length === 0 ? (
        <p className="meta">기다리는 가입 신청이 없습니다. 로그인 화면의 회원 가입으로 보낸 신청이 여기에 모입니다.</p>
      ) : (
        <table className="tbl" aria-label="가입 신청">
          <thead>
            <tr><th>아이디</th><th>이름</th><th>부서</th><th>희망 역할</th><th>신청한 때</th><th><span className="sr">처리</span></th></tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const mine = canManageAccount(me, r.role)
              const why = mine ? undefined : '이 역할의 계정을 만들 권한이 없습니다.'
              return (
                <tr key={r.id}>
                  <td className="mono">{r.login}</td>
                  <td>{r.displayName}</td>
                  <td>{r.department}</td>
                  <td>{r.roleLabel}</td>
                  <td className="nowrap">{seoulText(r.createdAt)}</td>
                  <td className="nowrap signupacts">
                    <button type="button" className="btn sm primary" aria-label={`${r.login} 가입 승인`} disabled={!mine} title={why}
                      onClick={() => setApproving(r)}>승인</button>
                    <button type="button" className="btn sm" aria-label={`${r.login} 가입 거절`} disabled={!mine} title={why}
                      onClick={() => setRejecting(r)}>거절</button>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      )}
      {approving && (
        <Approve request={approving} onClose={() => setApproving(null)} onDone={async (made) => {
          await load()
          onApproved(made)
        }} />
      )}
      {rejecting && (
        <ConfirmDialog title={`${rejecting.login}의 가입 신청을 거절할까요?`} submitLabel="거절"
          note="신청이 지워지고 계정은 만들어지지 않습니다. 그 아이디로 다시 신청할 수 있습니다."
          onClose={() => setRejecting(null)}
          onConfirm={async () => {
            try {
              await api.post(`/api/admin/signups/${rejecting.id}/reject`)
              await load()
              return null
            } catch (e) {
              await load()
              return message(e, '가입 신청을 거절하지 못했습니다. 잠시 뒤 다시 해 보세요.')
            }
          }} />
      )}
    </section>
  )
}

/** 승인: the role, first the one asked for, and the 업무 the account starts with. */
function Approve({ request, onClose, onDone }: { request: SignupRequest; onClose: () => void; onDone: (made: AdminUser) => Promise<void> }) {
  const { user: me } = useAuth()
  const { bizList } = useBiz()
  const grantable = rolesFor(me)
  const [role, setRole] = useState<Role>(grantable.some((r) => r.value === request.role) ? request.role : grantable[grantable.length - 1].value)
  const [biz, setBiz] = useState<number[]>([])
  return (
    <FormDialog title={`${request.login} 가입 승인`} submitLabel="승인" busyLabel="승인하는 중…" onClose={onClose}
      note={`${request.displayName}${request.department ? ` (${request.department})` : ''}의 계정을 만듭니다. 바로 로그인할 수 있고 비밀번호는 신청할 때 정한 것입니다.`}
      onSubmit={async () => {
        try {
          const made = await api.post<AdminUser>(`/api/admin/signups/${request.id}/approve`, { role, bizIds: biz })
          forgetUsers()
          await onDone(made)
          return null
        } catch (e) {
          return message(e, '가입 신청을 승인하지 못했습니다. 잠시 뒤 다시 해 보세요.')
        }
      }}>
      <label className="field">
        <span>역할</span>
        <select className="sel" value={role} onChange={(e) => setRole(e.target.value as Role)}>
          {grantable.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
        </select>
      </label>
      <fieldset className="choices">
        <legend>업무</legend>
        {bizList.filter((b) => b.active).map((b) => (
          <label key={b.id} className="check">
            <input type="checkbox" checked={biz.includes(b.id)}
              onChange={(e) => setBiz(e.target.checked ? [...biz, b.id] : biz.filter((id) => id !== b.id))} />
            {b.name}
          </label>
        ))}
      </fieldset>
    </FormDialog>
  )
}
