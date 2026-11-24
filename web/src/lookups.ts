import { api } from './api/http'

/** GET /api/users: every user, inactive ones too, so old 담당자 keep their names. */
export interface UserRef {
  id: number
  login: string
  displayName: string
  department: string
  active: boolean
}

export interface SystemRef {
  id: number
  name: string
  sortKey: string
}

let users: Promise<UserRef[]> | null = null
const systems = new Map<number, Promise<SystemRef[]>>()

/** The users, fetched once per page and shared by every grid; a failed fetch is not cached. */
export function loadUsers(): Promise<UserRef[]> {
  if (!users) {
    users = api.get<UserRef[]>('/api/users').catch((e: unknown) => {
      users = null
      throw e
    })
  }
  return users
}

/** The project's 현행 시스템, fetched once per page and project; a failed fetch is not cached. */
export function loadSystems(projectId: number): Promise<SystemRef[]> {
  let p = systems.get(projectId)
  if (!p) {
    p = api.get<SystemRef[]>(`/api/projects/${projectId}/systems`).catch((e: unknown) => {
      systems.delete(projectId)
      throw e
    })
    systems.set(projectId, p)
  }
  return p
}

/** Forgets what was loaded, so the next call fetches again. */
export function resetLookups(): void {
  users = null
  systems.clear()
}
