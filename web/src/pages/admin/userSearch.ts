import type { AdminUser } from '../../api/types'

/** 찾기 in the admin tables: the 아이디, 이름 or 부서 holds the text, case aside. */
export function matchesUser(u: Pick<AdminUser, 'login' | 'displayName' | 'department'>, q: string): boolean {
  const t = q.trim().toLocaleLowerCase()
  return [u.login, u.displayName, u.department].some((v) => (v ?? '').toLocaleLowerCase().includes(t))
}

/** The word with 로 or 으로, as its last sound asks (a final consonant but ㄹ takes 으로). */
export function ro(word: string): string {
  const c = word.charCodeAt(word.length - 1)
  if (c < 0xac00 || c > 0xd7a3) return `${word}로`
  const last = (c - 0xac00) % 28
  return `${word}${last === 0 || last === 8 ? '로' : '으로'}`
}
