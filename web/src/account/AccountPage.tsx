import { useState } from 'react'
import { PasswordForm } from '../pages/PasswordPage'
import { McpTokens } from './McpTokens'

/** 내 계정: what a person manages of their own, their password and their AI 연결 tokens. */
export function AccountPage() {
  const [changed, setChanged] = useState(false)
  return (
    <div className="account">
      <h1 className="sr">내 계정</h1>
      <PasswordForm autoFocus={false} onDone={() => setChanged(true)} />
      {changed && <p className="notice" role="status">비밀번호를 바꿨습니다.</p>}
      <McpTokens />
    </div>
  )
}
