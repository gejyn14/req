import type { FieldType, ResolvedTemplate } from '../api/types'
import { josa } from '../josa'
import type { ItemKind, Meta } from '../meta'

/**
 * One grid column. Keys (shared with saved views, export and import):
 * `rowNum`; core `code`, `name`, `biz`, `system`, `owner`, `status`; a child's `parent` (its code); template
 * `fields.<key>`; 구분 `originLabel`;
 * link columns `link:<TYPE>:out` / `link:<TYPE>:in`; counts `count:attachments`, `count:comments`, `count:impact` (open 영향확인 flags),
 * on the types a 현행 분석 writes `count:ai` (1: AI 작성 · 검토 전) and `count:proposals`;
 * a list compared with another point's `change:mark` and `change:cells` (baseline/changes.ts), never in a saved view.
 */
export interface ColumnDef {
  key: string
  label: string
  kind: 'core' | 'field' | 'link' | 'count' | 'change'
  fieldType?: FieldType
  readOnly: boolean
  required: boolean
  width: number
  choices?: string[]
  /** A field column one 업무 added (열 추가): that 업무's id. */
  bizId?: number | null
  /** Hidden until a view shows it (the column menu lists it with the other hidden columns). */
  defaultHidden?: boolean
  /** What the column holds, as the header's and the 정보 label's tooltip. */
  hint?: string
  /** 칸 설명 (the template field's help): behind a ? in the header, a caption under the input. */
  help?: string
  /** A 산출물's 상태 column: its 작성완료, which a cell moves into only with every 필수 칸 and out of only with a reason. */
  done?: string
}

export const ROW_NUM = 'rowNum'
export const AI_COUNT = 'count:ai'
/** 쓰는 것 변경: on the 프로그램 list, how many of the 화면, 테이블 and 인터페이스 a row uses changed since a 기준선. */
export const USED_CHANGES = 'count:used'
export const USED_BY_TYPE = 'PROGRAM'
export const PROPOSAL_COUNT = 'count:proposals'

/** The types a 현행 분석 writes (AnalysisCheck.TYPES): their lists, and their rows', carry its marks. */
const ANALYSED: ReadonlySet<string> = new Set(['ENTITY', 'SCREEN', 'PROCESS', 'PROGRAM', 'INTERFACE', 'TABLE'])

const FIELD_WIDTH: Record<FieldType, number> = {
  TEXT: 160, LONG_TEXT: 260, RICH_TEXT: 260, NUMBER: 90, DATE: 110, SELECT: 110, MULTI_SELECT: 160, USER: 100, BOOLEAN: 64, ITEM_REF: 120,
}

/** Code and name headers where "<type label>ID / <type label>명" would read badly. */
const CODE_NAME_LABELS: Record<string, [string, string]> = {
  GOAL: ['과제ID', '과제명'],
  BIZ_REQ: ['요구사항ID', '요구사항명'],
  BA_REQ: ['요구사항ID', '요구사항명'],
  IT_REQ: ['요건ID', '요건명'],
  SCREEN_IO: ['항목ID', '항목명'],
  PROCESS: ['프로세스ID', '프로세스명'],
  PROGRAM_IO: ['항목ID', '항목명'],
  TABLE: ['테이블 물리명', '테이블 논리명'],
  TABLE_COLUMN: ['컬럼 물리명', '컬럼 논리명'],
  UNIT_TEST: ['케이스ID', '케이스명'],
}

/** What a read-only table of items shows (개발 명세's children, a document's IO view): code, name, 구분 and the fields. */
export function tableColumns(cols: ColumnDef[]): ColumnDef[] {
  return cols.filter((c) => c.key === 'code' || c.key === 'name' || c.key === 'originLabel' || c.kind === 'field')
}

/** The 구분 column, exactly as req.link.OriginLabel: blank for requirements, then 신규, 변경 or 현행. */
export function originLabel(kind: ItemKind, origin: string, incomingReqItemLinks: number): string {
  if (kind === 'REQUIREMENT') return ''
  if (origin === 'NEW') return '신규'
  return incomingReqItemLinks > 0 ? '변경' : '현행'
}

function core(key: string, label: string, width: number, extra: Partial<ColumnDef> = {}): ColumnDef {
  return { key, label, kind: 'core', fieldType: 'TEXT', readOnly: false, required: false, width, ...extra }
}

function choicesOf(options: Record<string, unknown>): string[] | undefined {
  const c = options?.choices
  return Array.isArray(c) ? c.map(String) : undefined
}

const SYSTEM_HINT = '이 항목이 지금 있는 현행 시스템입니다. 관리자가 정한 목록에서 고릅니다.'
/** Why a 구분 cell takes nothing typed or pasted: its header says it, and so does a notice when one does. */
export const ORIGIN_RULE = '구분은 BA 요구사항과 이으면 변경이 됩니다. 신규는 엑셀 가져오기에서 정합니다.'
/** How a link cell works (F22): its header says it. */
export const LINK_RULE = '코드를 쉼표나 줄바꿈으로 나눠 적습니다. 칸에서 지운 코드는 연결이 끊깁니다.'
const ORIGIN_HINT = `현행, 변경, 신규입니다. ${ORIGIN_RULE}`
/** A 산출물's 상태 header says what its 작성완료 asks (req.flow.Transitions). */
export const doneHint = (done: string) => `필수 칸을 모두 채워야 ${done}${josa(done, '으로/로')} 바꿉니다. ${done}에서 바꿀 때는 사유를 적고, 사유는 댓글로 남습니다.`

/**
 * The live 프로그램 list's columns with 쓰는 것 변경 right after 상태 (after 담당자 without one). It comes from a read of
 * its own, so neither a 기준선's list nor the export (ExportColumns, mirrored by buildColumns) has it.
 */
export function withUsedColumn(type: string, cols: ColumnDef[]): ColumnDef[] {
  if (type !== USED_BY_TYPE) return cols
  const at = cols.findIndex((c) => c.key === 'status') + 1 || cols.findIndex((c) => c.key === 'owner') + 1
  const used: ColumnDef = {
    key: USED_CHANGES, label: '쓰는 것 변경', kind: 'count', readOnly: true, required: false, width: 92,
    hint: '이 프로그램이 쓰는 화면, 테이블, 인터페이스 가운데 기준선 이후 추가되거나 바뀐 것의 수입니다. 기준선 비교를 켜면 고른 기준선과, 끄면 마지막 설계 확정 기준선과 비교합니다.',
  }
  return [...cols.slice(0, at), used, ...cols.slice(at)]
}

/**
 * The columns of a list, in order: row number; code and name; a child's parent code; 업무, 현행 시스템 (unless `system` is
 * false: see lookups.systemsShown), 구분, 담당자, 상태 (read-only for a type with a workflow: its 진행 actions move it); the
 * template fields visible under the selected 업무 (null = 전체: project-wide fields only); one column per link direction
 * the type takes part in, whose cell is the other ends' codes (LinkCells on the server); the 첨부, 댓글 and 영향 counts.
 */
export function buildColumns(
  meta: Meta, template: ResolvedTemplate, type: string, bizSelected: number | null, { system = true }: { system?: boolean } = {},
): ColumnDef[] {
  const t = meta.itemTypes.find((x) => x.code === type)
  const kind: ItemKind = t?.kind ?? 'DELIVERABLE'
  const [codeLabel, nameLabel] = CODE_NAME_LABELS[type] ?? [`${t?.label ?? type}ID`, `${t?.label ?? type}명`]

  const cols: ColumnDef[] = [
    core(ROW_NUM, '#', 56, { readOnly: true }),
    core('code', codeLabel, 130),
    core('name', nameLabel, 220),
  ]
  if (kind === 'CHILD' && t?.parent) {
    const p = meta.itemTypes.find((x) => x.code === t.parent)
    cols.push(core('parent', CODE_NAME_LABELS[t.parent]?.[0] ?? `${p?.label ?? t.parent}ID`, 130, { readOnly: true }))
  }
  cols.push(core('biz', '업무', 90, { fieldType: 'SELECT', readOnly: kind === 'CHILD' }))
  if (system) cols.push(core('system', '현행 시스템', 110, { hint: SYSTEM_HINT }))
  if (kind !== 'REQUIREMENT') cols.push(core('originLabel', '구분', 64, { readOnly: true, hint: ORIGIN_HINT }))
  cols.push(core('owner', '담당자', 90, { fieldType: 'USER' }))
  if (template.statuses.length > 0) {
    cols.push(core('status', '상태', 90, {
      fieldType: 'SELECT', choices: [...template.statuses], readOnly: t?.workflow === true, ...(t?.done ? { done: t.done, hint: doneHint(t.done) } : {}),
    }))
  }

  for (const f of template.fields) {
    if (f.bizId !== null && f.bizId !== bizSelected) continue
    cols.push({
      key: `fields.${f.key}`,
      label: f.label,
      kind: 'field',
      fieldType: f.type,
      readOnly: false,
      required: f.required,
      width: FIELD_WIDTH[f.type] ?? 140,
      choices: choicesOf(f.options),
      bizId: f.bizId,
      ...(f.help ? { help: f.help } : {}),
    })
  }

  for (const lt of meta.linkTypes) {
    const out = lt.pairs.some(([from]) => from === type)
    const into = lt.pairs.some(([, to]) => to === type)
    const link = (dir: 'out' | 'in', label: string): ColumnDef =>
      ({ key: `link:${lt.code}:${dir}`, label, kind: 'link', readOnly: false, required: false, width: 160, hint: `${label}입니다. ${LINK_RULE}` })
    if (lt.lateral && out && into) {
      cols.push(link('out', lt.forwardLabel)) // undirected: one column shows both directions
      continue
    }
    if (out) cols.push(link('out', lt.forwardLabel))
    if (into) cols.push(link('in', lt.reverseLabel))
  }

  // The row number already marks open comments and 영향확인, so the counts wait in the column menu.
  const count = (key: string, label: string): ColumnDef => ({ key, label, kind: 'count', readOnly: true, required: false, width: 56, defaultHidden: true })
  cols.push(count('count:attachments', '첨부'), count('count:comments', '댓글'), count('count:impact', '영향'))
  if (ANALYSED.has(type) || ANALYSED.has(t?.parent ?? '')) {
    cols.push({ ...count(AI_COUNT, 'AI 검토 전'), width: 72, hint: '현행 분석이 쓰고 아직 검토하지 않은 행은 1입니다.' },
      { ...count(PROPOSAL_COUNT, '제안'), hint: '다시 가져온 현행 분석이 바꾸거나 지우자고 하는 것의 수입니다. 삭제 제안도 셉니다.' })
  }
  return cols
}
