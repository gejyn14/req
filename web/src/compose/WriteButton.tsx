import { PenLine } from 'lucide-react'
import { Link } from 'react-router'
import { useAuth } from '../auth/AuthContext'
import { canWrite } from './draft'

/** 요구사항 쓰기, for whoever may write a 현업 요구사항: the first thing a 현업 does, so theirs is the primary button. */
export function WriteButton() {
  const { user } = useAuth()
  if (!user || !canWrite(user)) return null
  return <Link className={user.role === 'BUSINESS' ? 'btn primary' : 'btn'} to="/write"><PenLine />요구사항 쓰기</Link>
}
