import type { Role } from '../../api/types'

/** GET /api/admin/projects/{p}/usage (req.usage.UsageView). Days are Seoul dates, `yyyy-MM-dd`. */
export interface UsageView {
  from: string
  to: string
  accounts: { role: Role; accounts: number; neverSignedIn: number }[]
  activeUsers: DayCount[]
  /** The people assigned to each 업무 who signed in that day (bizId null: those assigned to none). */
  bizActive: { day: string; bizId: number | null; count: number }[]
  created: Created[]
  comments: DayCount[]
  biz: BizUsage[]
  /** 확인 응답 시간: null until the 확인 workflow measures it. */
  confirmResponseTime: null
}

export interface DayCount {
  day: string
  role: Role
  count: number
}

export interface Created {
  day: string
  role: Role
  type: string
  written: number
  imported: number
}

/** `bizId` null: the items with no 업무. */
export interface BizUsage {
  bizId: number | null
  code: string | null
  name: string | null
  items: number
  undocumented: number
  lastActivity: string | null
  /** The active accounts assigned to the 업무. */
  assigned: number
}

/** One row of a table by role: what each role wrote, what was imported, and the row's total. */
export interface RoleRow {
  key: string
  byRole: Record<Role, number>
  imported: number
  total: number
}

const day = (d: Date) => d.toISOString().slice(0, 10)

/** The days from `from` to `to` (`yyyy-MM-dd`), newest first. */
export function windowDays(from: string, to: string): string[] {
  const out: string[] = []
  for (const d = new Date(`${to}T00:00:00Z`); day(d) >= from; d.setUTCDate(d.getUTCDate() - 1)) out.push(day(d))
  return out
}

/** A row for each of `keys`, in order, summing what of `xs` has that key: `written` by role, `imported` apart. */
export function byRole<T extends { role: Role }>(keys: string[], xs: T[], keyOf: (x: T) => string, written: (x: T) => number,
  imported: (x: T) => number = () => 0): RoleRow[] {
  const rows = new Map<string, RoleRow>(keys.map((key) => [key, { key, byRole: { ADMIN: 0, PM: 0, BA: 0, DEV: 0, BUSINESS: 0, VIEWER: 0 }, imported: 0, total: 0 }]))
  for (const x of xs) {
    const row = rows.get(keyOf(x))
    if (!row) continue
    row.byRole[x.role] += written(x)
    row.imported += imported(x)
    row.total += written(x) + imported(x)
  }
  return [...rows.values()]
}

/** How many of an 업무's people (null: of none) signed in on each day. */
export function bizLogins(usage: UsageView, bizId: number | null): Map<string, number> {
  return new Map(usage.bizActive.filter((b) => b.bizId === bizId).map((b) => [b.day, b.count]))
}

/** The 현업 요구사항 of the window: written in req, and imported. */
export function bizReqShare(created: Created[]): { written: number; imported: number } {
  let written = 0
  let imported = 0
  for (const c of created) {
    if (c.type !== 'BIZ_REQ') continue
    written += c.written
    imported += c.imported
  }
  return { written, imported }
}
