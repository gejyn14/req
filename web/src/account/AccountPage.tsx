import { useState } from 'react'
import { useAuth } from '../auth/AuthContext'
import { useBiz } from '../biz/BizContext'
import { PasswordForm } from '../pages/PasswordPage'
import { McpTokens } from './McpTokens'

/** 내 계정: who I am here, then what a person manages of their own, their password and their AI 연결 tokens. One column. */
export function AccountPage() {
  const [changed, setChanged] = useState(false)
  return (
    <section className="page account" aria-labelledby="account-title">
      <h2 id="account-title">내 계정</h2>
      <MyInfo />
      <PasswordForm autoFocus={false} heading="h3" onDone={() => setChanged(true)} />
      {changed && <p className="notice" role="status">비밀번호를 바꿨습니다.</p>}
      <McpTokens />
    </section>
  )
}

/** 내 정보, read-only: a 관리자 or PM changes them in 사용자 관리. 담당 업무 names this project's. */
function MyInfo() {
  const { user } = useAuth()
  const { bizList } = useBiz()
  if (!user) return null
  const biz = bizList.filter((b) => user.bizIds.includes(b.id)).map((b) => b.name)
  return (
    <section className="card" aria-labelledby="me-title">
      <h3 id="me-title">내 정보</h3>
      <dl className="myinfo">
        <dt>아이디</dt>
        <dd className="mono">{user.login}</dd>
        <dt>이름</dt>
        <dd>{user.displayName}</dd>
        <dt>부서</dt>
        <dd>{user.department || '없음'}</dd>
        <dt>역할</dt>
        <dd>{user.roleLabel}</dd>
        <dt>담당 업무</dt>
        <dd>{biz.length > 0 ? biz.join(', ') : '없음'}</dd>
      </dl>
      <p className="meta">이름, 부서, 역할과 업무는 관리자가 사용자 관리에서 바꿉니다.</p>
    </section>
  )
}
