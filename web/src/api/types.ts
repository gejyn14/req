export type Role = 'ADMIN' | 'BA' | 'DEV' | 'BUSINESS' | 'VIEWER'

export const ROLES: { value: Role; label: string }[] = [
  { value: 'ADMIN', label: '관리자' },
  { value: 'BA', label: 'BA' },
  { value: 'DEV', label: '설계/개발' },
  { value: 'BUSINESS', label: '현업' },
  { value: 'VIEWER', label: '조회' },
]

/** The signed-in user (GET /api/auth/me). */
export interface SessionUser {
  id: number
  login: string
  displayName: string
  role: Role
  roleLabel: string
  bizIds: number[]
  mustChangePassword: boolean
}

/** A row of the user administration list. */
export interface AdminUser {
  id: number
  login: string
  displayName: string
  department: string
  role: Role
  roleLabel: string
  active: boolean
  mustChangePassword: boolean
  locked: boolean
}

export type CreatedUser = AdminUser & { tempPassword: string }
