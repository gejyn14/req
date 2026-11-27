import type { ColumnDef } from '../grid/columns'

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
}

/** The most the button waits for the outbox to drain before it exports what the server has. */
export const SAVE_WAIT_MS = 10_000

/** The shown rows in view order, never a group header or a row not created on the server yet (temp ids are 0 or less). */
export function exportBody(
  type: string, rows: { id: number }[], columns: Pick<ColumnDef, 'key' | 'width'>[], baselineId?: number, compare?: ExportBody['compare'],
): ExportBody {
  const widths: Record<string, number> = {}
  for (const c of columns) widths[c.key] = Math.round(c.width)
  const body: ExportBody = { type, itemIds: rows.map((r) => r.id).filter((id) => id > 0), columns: columns.map((c) => c.key), widths }
  if (baselineId !== undefined) body.baselineId = baselineId
  if (compare) body.compare = compare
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

export const UNSAVED_NOTICE = '저장되지 않은 변경은 제외되었습니다'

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
    const { blob, disposition } = await d.postFile(`/api/projects/${d.projectId}/export`, exportBody(d.type, d.rows, d.columns, d.baselineId, d.compare))
    await d.saveFile(fileNameOf(disposition, `${d.typeLabel}.xlsx`), blob)
    if (left) d.notify(UNSAVED_NOTICE)
  } catch (e) {
    d.notify(e instanceof Error && e.message ? e.message : '내보내지 못했습니다.')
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
    d.notify(e instanceof Error && e.message ? e.message : '내보내지 못했습니다.')
  } finally {
    d.progress(null)
  }
}
