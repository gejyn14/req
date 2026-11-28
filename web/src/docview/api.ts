/**
 * A project's print template (req.print.PrintTemplate): plain text only, shown as text. The title, header and footer
 * may name the words of {@link PLACEHOLDERS}, which {@link fillTemplate} fills in.
 */
export interface PrintTemplate {
  titleFormat: string
  company: string
  header: string
  footer: string
  logo: { id: number; fileName: string } | null
  /** Null while the project prints with the defaults. */
  updatedAt: string | null
}

export const DEFAULT_TITLE = '{프로젝트} {목록} 정의서'
export const DEFAULT_TEMPLATE: PrintTemplate = { titleFormat: DEFAULT_TITLE, company: '', header: '', footer: '', logo: null, updatedAt: null }

export const printTemplatePath = (projectId: number) => `/api/projects/${projectId}/print-template`
export const printTemplateAdminPath = (projectId: number) => `/api/admin/projects/${projectId}/print-template`
export const logoSrc = (id: number) => `/api/attachments/${id}`

/** A list's document page, under the list's own address params (its 업무 and the other conditions). */
export const documentPath = (type: string, search = '') => `/lists/${encodeURIComponent(type)}/document${search}`

/** What a printed document's words stand for. */
export interface DocVars {
  project: string
  list: string
  biz: string
  /** The 기준선's name; null for the list as it is now. */
  baseline: string | null
  /** yyyy-MM-dd. */
  date: string
}

/** The words a title, header or footer may name, and what each stands for. */
export const PLACEHOLDERS: [string, string][] = [
  ['{프로젝트}', '프로젝트 이름'], ['{목록}', '목록 이름'], ['{업무}', '업무'], ['{기준선}', '기준선 이름'], ['{날짜}', '인쇄한 날'],
]

/**
 * The text with its words filled in. Without a 기준선 its word is empty, and a bracket it leaves empty goes with it, so
 * "{목록} 정의서 ({기준선})" reads "화면 정의서" for the list now.
 */
export function fillTemplate(format: string, v: DocVars): string {
  const by: Record<string, string> = { '{프로젝트}': v.project, '{목록}': v.list, '{업무}': v.biz, '{기준선}': v.baseline ?? '', '{날짜}': v.date }
  return format
    .replace(/\{(프로젝트|목록|업무|기준선|날짜)\}/g, (w) => by[w])
    .replace(/[([]\s*[)\]]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}
