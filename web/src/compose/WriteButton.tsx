import { PenLine } from 'lucide-react'
import { Link } from 'react-router'
import { useAuth } from '../auth/AuthContext'
import { canWrite } from './draft'

/**
 * 요구사항 쓰기 (B: 요청 쓰기), for whoever may write a 현업 요구사항: the first thing a 현업 does, so theirs is the primary
 * button. `to`: the composer with what it starts with (B's 소속).
 */
export function WriteButton({ to = '/write', className }: { to?: string; className?: string }) {
  const { user } = useAuth()
  if (!user || !canWrite(user)) return null
  const cls = [user.role === 'BUSINESS' ? 'btn primary' : 'btn', className].filter(Boolean).join(' ')
  return <Link className={cls} to={to}><PenLine />{user.uiVariant === 'B' ? '요청 쓰기' : '요구사항 쓰기'}</Link>
}
