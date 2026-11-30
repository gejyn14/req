import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { api } from '../api/http'
import { useAuthMaybe } from '../auth/AuthContext'
import { can } from '../permissions'
import { tops } from './tree'

export interface BizItem {
  id: number
  code: string
  name: string
  active: boolean
  /** The 업무 it sits under; null or absent at the top. */
  parentId?: number | null
}

export interface ProjectItem {
  id: number
  code: string
  name: string
  /** The item types the project leaves out of the menu (프로젝트 관리's 쓰는 목록). */
  hiddenTypes?: string[]
  /** 다시 알림: days a waiting 확인요청 or 영향확인 waits before the bell tells again; 0 for never. */
  remindDays?: number
}

/** The list filter's choice: one 업무 (with those under it), the user's own 업무 ('mine', when they have several), or 전체 (null). */
export type BizPick = number | 'mine' | null

interface BizState {
  project: ProjectItem | null
  /** The project's active 업무, in tree order. */
  bizList: BizItem[]
  /** The 업무 assigned to the user: the highest of those they hold. */
  own: number[]
  pick: BizPick
  setPick: (pick: BizPick) => void
  /** The one 업무 the choice names (the template, the columns), or null for 전체 or several. */
  bizId: number | null
  /** The 업무 whose rows the lists show, each with those under it; null for every row. */
  bizIn: number[] | null
  /** Where a new item goes when nothing else says: the 업무 chosen, else the user's only own one, else null (the form asks). */
  newBiz: number | null
  /** One 업무 or 전체. */
  setBiz: (id: number | null) => void
  reload: () => Promise<void>
}

const STORAGE_KEY = 'req.biz'
/** What is stored for 전체 once someone chose it, so it is not taken for "never chose". */
const ALL = 'all'
const MINE = 'mine'
const BizContext = createContext<BizState | null>(null)

/** The choice made last in this browser by this user, undefined when none was ever made. */
function readStored(key: string): BizPick | undefined {
  try {
    const v = localStorage.getItem(key)
    if (v === null) return undefined
    if (v === ALL) return null
    if (v === MINE) return 'mine'
    const n = Number(v)
    return Number.isInteger(n) ? n : undefined
  } catch {
    return undefined
  }
}

function writeStored(key: string, pick: BizPick): void {
  try {
    localStorage.setItem(key, pick === null ? ALL : String(pick))
  } catch {
    // storage unavailable: the choice just is not remembered
  }
}

/**
 * Current project, its active 업무, and the 업무 filter choice shared by every list page, kept per user in this browser.
 * `own`: the 업무 the user holds (/api/auth/me's bizIds). One who never chose starts at their own 업무, or 전체 with none.
 */
export function BizProvider({ children, own: held = [], userId }: { children: ReactNode; own?: number[]; userId?: number }) {
  const key = userId === undefined ? STORAGE_KEY : `${STORAGE_KEY}.${userId}`
  const [project, setProject] = useState<ProjectItem | null>(null)
  const [bizList, setBizList] = useState<BizItem[]>([])
  const [stored, setStored] = useState<{ key: string; pick: BizPick | undefined }>(() => ({ key, pick: readStored(key) }))
  const selected = stored.key === key ? stored.pick : readStored(key)

  const reload = useCallback(async () => {
    try {
      const projects = await api.get<ProjectItem[]>('/api/projects')
      const p = projects[0] ?? null
      setProject(p)
      setBizList(p ? await api.get<BizItem[]>(`/api/projects/${p.id}/biz`) : [])
    } catch {
      setProject(null)
      setBizList([])
    }
  }, [])

  useEffect(() => {
    void reload()
  }, [reload])

  const setPick = useCallback((pick: BizPick) => {
    setStored({ key, pick })
    writeStored(key, pick)
  }, [key])
  const setBiz = useCallback((id: number | null) => setPick(id), [setPick])

  const heldKey = held.join(',')
  const own = useMemo(() => tops(bizList, heldKey ? heldKey.split(',').map(Number) : []), [bizList, heldKey])
  const fallback: BizPick = own.length === 0 ? null : own.length === 1 ? own[0] : 'mine'
  const chosen = selected === undefined ? fallback : selected
  // A stored 업무 that is no longer active, or 'mine' with none, means 전체.
  const pick: BizPick = chosen === 'mine' ? (own.length ? 'mine' : null) : chosen !== null && bizList.some((b) => b.id === chosen) ? chosen : null
  const bizId = pick === 'mine' ? (own.length === 1 ? own[0] : null) : pick
  const ownKey = own.join(',')
  const bizIn = useMemo(
    () => (pick === 'mine' ? ownKey.split(',').map(Number) : pick === null ? null : [pick]),
    [pick, ownKey],
  )
  const newBiz = bizId ?? (own.length === 1 ? own[0] : null)

  const value = useMemo(
    () => ({ project, bizList, own, pick, setPick, bizId, bizIn, newBiz, setBiz, reload }),
    [project, bizList, own, pick, setPick, bizId, bizIn, newBiz, setBiz, reload],
  )
  return <BizContext.Provider value={value}>{children}</BizContext.Provider>
}

/**
 * Adds an 업무 where one is being chosen (a picker's "'이름' 업무 추가", the tree's +), as 프로젝트 관리's 업무 추가 does:
 * its code is made, and the 업무 list and the user's own 업무 are read again before it resolves. Null for one who may not
 * add 업무 at all; whether they may add under one parent is canAddBiz's.
 */
export function useAddBiz(): ((name: string, parentId: number | null) => Promise<BizItem>) | null {
  const biz = useContext(BizContext)
  const auth = useAuthMaybe()
  const projectId = biz?.project?.id
  const reload = biz?.reload
  const refresh = auth?.refresh
  const allowed = can(auth?.user, 'ADD_BIZ')
  return useMemo(() => {
    if (!allowed || projectId === undefined || !reload) return null
    return async (name: string, parentId: number | null) => {
      const made = await api.post<BizItem>(`/api/admin/projects/${projectId}/biz`, { name: name.trim(), parentId })
      await Promise.all([reload(), refresh?.()])
      return made
    }
  }, [allowed, projectId, reload, refresh])
}

/** The current project's id; null before it is known or outside the app's pages. */
export function useProjectId(): number | null {
  return useContext(BizContext)?.project?.id ?? null
}

const NO_BIZ: BizItem[] = []

/** The project's active 업무; none outside BizProvider. */
export function useBizList(): BizItem[] {
  return useContext(BizContext)?.bizList ?? NO_BIZ
}

export function useBiz(): BizState {
  const ctx = useContext(BizContext)
  if (!ctx) throw new Error('useBiz must be used inside BizProvider')
  return ctx
}
