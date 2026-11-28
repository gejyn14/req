import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { api } from '../api/http'

export interface BizItem {
  id: number
  code: string
  name: string
  active: boolean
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

interface BizState {
  project: ProjectItem | null
  /** The project's active 업무, in order. */
  bizList: BizItem[]
  /** The selected 업무, or null for 전체. */
  bizId: number | null
  setBiz: (id: number | null) => void
  reload: () => Promise<void>
}

const STORAGE_KEY = 'req.biz'
/** What is stored for 전체 once someone chose it, so it is not taken for "never chose". */
const ALL = 'all'
const BizContext = createContext<BizState | null>(null)

/** The 업무 chosen last in this browser, null for 전체, undefined when none was ever chosen. */
function readStored(): number | null | undefined {
  try {
    const v = localStorage.getItem(STORAGE_KEY)
    if (v === null) return undefined
    if (v === ALL) return null
    const n = Number(v)
    return Number.isInteger(n) ? n : undefined
  } catch {
    return undefined
  }
}

function writeStored(id: number | null): void {
  try {
    localStorage.setItem(STORAGE_KEY, id === null ? ALL : String(id))
  } catch {
    // storage unavailable: the choice just is not remembered
  }
}

/**
 * Current project, its active 업무, and the 업무 filter choice shared by every list page. `own`: the 업무 the user
 * is assigned. One who has only one starts at it until they choose.
 */
export function BizProvider({ children, own = [] }: { children: ReactNode; own?: number[] }) {
  const [project, setProject] = useState<ProjectItem | null>(null)
  const [bizList, setBizList] = useState<BizItem[]>([])
  const [selected, setSelected] = useState<number | null | undefined>(readStored)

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

  const setBiz = useCallback((id: number | null) => {
    setSelected(id)
    writeStored(id)
  }, [])

  const mine = own.filter((id) => bizList.some((b) => b.id === id))
  const chosen = selected === undefined ? (mine.length === 1 ? mine[0] : null) : selected
  // A stored id that no longer names an active 업무 means 전체.
  const bizId = chosen !== null && bizList.some((b) => b.id === chosen) ? chosen : null

  const value = useMemo(() => ({ project, bizList, bizId, setBiz, reload }), [project, bizList, bizId, setBiz, reload])
  return <BizContext.Provider value={value}>{children}</BizContext.Provider>
}

/** The current project's id; null before it is known or outside the app's pages. */
export function useProjectId(): number | null {
  return useContext(BizContext)?.project?.id ?? null
}

export function useBiz(): BizState {
  const ctx = useContext(BizContext)
  if (!ctx) throw new Error('useBiz must be used inside BizProvider')
  return ctx
}
