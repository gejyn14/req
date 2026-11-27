import type { ItemDto } from '../api/types'
import type { CellContext } from '../grid/cells'
import { USED_CHANGES, type ColumnDef } from '../grid/columns'
import { distinctValues, type Filter } from '../grid/viewModel'

/** What goes to POST /api/projects/{p}/export: the rows and columns as the list shows them now. Labels are the server's. */
export interface ExportBody {
  type: string
  itemIds: number[]
  columns: string[]
  widths: Record<string, number>
  /** The list as of this baseline (its copy, frozen names and labels) instead of the live one. */
  baselineId?: number
  /** The list compared with another point (a baseline, or null for now): its 비교 and 바뀐 곳 columns, its rows only that point has. */
  compare?: { against: number | null }
  /** What the list is narrowed by, in words: the file name and the sheet's first row say it. */
  conditions?: string[]
}

const OPS: Partial<Record<Filter['op'], string>> = { eq: '=', neq: '≠', gt: '>', lt: '<' }

/** One filter of the view in words: "상태 작성중, 검토중", "화면명 '조회' 포함", "금액 > 100", "기한 2031-06-01 ~ 2031-06-30". */
export function filterText(col: ColumnDef, f: Filter, items: ItemDto[], cells: CellContext | null): string {
  const v = f.value
  switch (f.op) {
    case 'empty':
      return `${col.label} 비어 있음`
    case 'notEmpty':
      return `${col.label} 비어 있지 않음`
    case 'contains':
      return `${col.label} '${String(v ?? '')}' 포함`
    case 'between': {
      const [lo, hi] = Array.isArray(v) ? v : []
      return `${col.label} ${lo ?? ''} ~ ${hi ?? ''}`
    }
    case 'in': {
      const labels = new Map(cells ? distinctValues(items, col, cells).map((d) => [d.value, d.label]) : [])
      return `${col.label} ${(Array.isArray(v) ? v : []).map((x) => labels.get(x) || String(x ?? '')).join(', ')}`
    }
    default:
      return `${col.label} ${OPS[f.op] ?? f.op} ${String(v ?? '')}`
  }
}

/**
 * What an exported list is narrowed by: the 업무 the top bar chose (unless a link names its own), what the link set,
 * and each filter of the view the link does not stand in for. Empty: the whole list.
 */
export function listConditions(o: {
  bar: string | null
  scope: string[]
  scopeKeys: Set<string>
  filters: Filter[]
  columns: ColumnDef[]
  items: ItemDto[]
  cells: CellContext | null
}): string[] {
  const out = o.bar ? [`업무 ${o.bar}`, ...o.scope] : [...o.scope]
  for (const f of o.filters) {
    const col = o.columns.find((c) => c.key === f.key)
    if (col && !o.scopeKeys.has(f.key)) out.push(filterText(col, f, o.items, o.cells))
  }
  return out
}

/** The most the button waits for the outbox to drain before it exports what the server has. */
export const SAVE_WAIT_MS = 10_000

/** The shown rows in view order, never a group header or a row not created on the server yet (temp ids are 0 or less). */
export function exportBody(
  type: string, rows: { id: number }[], columns: Pick<ColumnDef, 'key' | 'width'>[], baselineId?: number, compare?: ExportBody['compare'],
  conditions?: string[],
): ExportBody {
  const widths: Record<string, number> = {}
  // 쓰는 것 변경 comes from a read of its own, which the export does not make (withUsedColumn).
  const sent = columns.filter((c) => c.key !== USED_CHANGES)
  for (const c of sent) widths[c.key] = Math.round(c.width)
  const body: ExportBody = { type, itemIds: rows.map((r) => r.id).filter((id) => id > 0), columns: sent.map((c) => c.key), widths }
  if (baselineId !== undefined) body.baselineId = baselineId
  if (compare) body.compare = compare
  if (conditions?.length) body.conditions = conditions
  return body
}

/** The file name of a Content-Disposition: the UTF-8 `filename*`, else the plain `filename`, else the fallback. */
export function fileNameOf(disposition: string | null, fallback: string): string {
  if (disposition) {
    const star = /filename\*\s*=\s*UTF-8''([^;]+)/i.exec(disposition)
    if (star) {
      try {
        return decodeURIComponent(star[1].trim())
      } catch {
        // fall through to the ASCII name
      }
    }
    const plain = /filename\s*=\s*"([^"]*)"/i.exec(disposition)
    if (plain && plain[1]) return plain[1]
  }
  return fallback
}

export interface ExportDeps {
  projectId: number
  type: string
  typeLabel: string
  rows: { id: number }[]
  columns: Pick<ColumnDef, 'key' | 'width'>[]
  /** A baseline's list (BaselineListPage): nothing to wait for, and the server reads the baseline's copy. */
  baselineId?: number
  /** The list as compared (무엇이 바뀌었나). */
  compare?: ExportBody['compare']
  /** What the list is narrowed by ({@link listConditions}). */
  conditions?: string[]
  /** The sync socket's outbox: resolves when no batch is waiting for an answer. */
  whenSaved: () => Promise<void>
  /** Batches not answered yet. */
  unsaved: () => number
  postFile: (path: string, body: unknown) => Promise<{ blob: Blob; disposition: string | null }>
  saveFile: (name: string, data: Blob) => Promise<void>
  notify: (text: string) => void
  /** The button's label while it works: 저장 중… then 내보내는 중…. */
  progress: (text: string | null) => void
  waitMs?: number
}

export const UNSAVED_NOTICE = '저장하지 못한 변경은 빼고 내보냈습니다.'

/**
 * 엑셀 내보내기: waits for the edits still on their way to the server (at most 10s), then asks the server for the file,
 * which reflects what the server has, and saves it. Edits that were still unsaved after the wait are left out, and the
 * toast says so.
 */
export async function exportList(d: ExportDeps): Promise<void> {
  d.progress('저장 중…')
  try {
    let timer: ReturnType<typeof setTimeout> | undefined
    const waited = await Promise.race([
      d.whenSaved().then(() => true),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), d.waitMs ?? SAVE_WAIT_MS)
      }),
    ])
    clearTimeout(timer)
    const left = !waited && d.unsaved() > 0
    d.progress('내보내는 중…')
    const { blob, disposition } = await d.postFile(`/api/projects/${d.projectId}/export`, exportBody(d.type, d.rows, d.columns, d.baselineId, d.compare, d.conditions))
    await d.saveFile(fileNameOf(disposition, `${d.typeLabel}.xlsx`), blob)
    if (left) d.notify(UNSAVED_NOTICE)
  } catch (e) {
    d.notify(e instanceof Error && e.message ? e.message : '내보내지 못했습니다. 잠시 뒤 다시 해 보세요.')
  } finally {
    d.progress(null)
  }
}

/**
 * 문서 내보내기: the documents of the shown rows, in view order, as one zip the server writes from each document's last
 * readable copy (req.doc.DocExport). A document changed in the last moments may not be in it yet.
 */
export async function exportDocuments(d: Pick<ExportDeps, 'projectId' | 'type' | 'typeLabel' | 'rows' | 'postFile' | 'saveFile' | 'notify' | 'progress'>) {
  d.progress('내보내는 중…')
  try {
    const { blob, disposition } = await d.postFile(`/api/projects/${d.projectId}/documents/export`,
      { type: d.type, itemIds: d.rows.map((r) => r.id).filter((id) => id > 0) })
    await d.saveFile(fileNameOf(disposition, `${d.typeLabel}_문서.zip`), blob)
  } catch (e) {
    d.notify(e instanceof Error && e.message ? e.message : '내보내지 못했습니다. 잠시 뒤 다시 해 보세요.')
  } finally {
    d.progress(null)
  }
}
