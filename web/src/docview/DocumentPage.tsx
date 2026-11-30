import { ArrowLeft, Printer } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link, useParams } from 'react-router'
import { useAddressParams } from '../address'
import { api, ApiError } from '../api/http'
import { resolveLinks, type ResolvedLink } from '../api/links'
import type { ItemDto, ItemLabel, ListPayload, ResolvedTemplate } from '../api/types'
import { useAuth } from '../auth/AuthContext'
import { baselineBiz, baselineDocumentPage, baselineItemsPath, baselineOption, baselineTemplatePath, type BaselineList } from '../baseline/api'
import { frozenColumns, frozenContext } from '../baseline/FrozenStore'
import { useBaselines } from '../baseline/useBaselines'
import { useBiz } from '../biz/BizContext'
import { cellText, isEmpty, linkEnds, makeCellContext, rawValue, refIds, type CellContext } from '../grid/cells'
import { buildColumns, type ColumnDef } from '../grid/columns'
import { listBizId, scopedView, scopeKeys } from '../grid/listLink'
import { scopeConditions, useListScope } from '../grid/ListScope'
import { loadListView } from '../grid/useListView'
import { applyView, computeRows, splitRows } from '../grid/viewModel'
import { systemsShown } from '../lookups'
import { loadMeta, type ItemTypeMeta, type Meta } from '../meta'
import { listConditions } from '../pages/exportList'
import { platform } from '../platform'
import { RichBody } from '../richtext/RichBody'
import { docOf } from '../richtext/value'
import { useGapRows } from '../status/useGapRows'
import { seoulText } from '../time'
import { ErrorNote, Loading } from '../ui/State'
import { useDocumentTitle } from '../ui/title'
import { useNames, useRefs } from '../useLookups'
import { DEFAULT_TEMPLATE, fillTemplate, logoSrc, printTemplatePath, type DocVars, type PrintTemplate } from './api'
import { bodyColumn, fieldColumns, fieldRows, PAGE_SIZES, pageOf, pageSizeOf, shownText, wideField, type DocPage } from './model'
import './docview.css'
import { NotFound } from '../ui/NotFound'

const NO_IDS: number[] = []
/** The address params that are the document's own, not the list's: the list leaves them behind. */
const OWN = ['baseline', 'page', 'size']

/** A list as read: now (the list's own read) or as a 기준선 froze it (the baseline's read). */
interface Read {
  key: string
  items: ItemDto[]
  links: ResolvedLink[]
  frozen: BaselineList | null
}

const today = () => seoulText(new Date().toISOString()).slice(0, 10)

/**
 * /lists/:type/document — 문서로 보기: the list under its current view (filters, sort, 업무 and the address's conditions)
 * as a document, one section per row in list order, read only. `?baseline=` reads it as that 기준선 froze it; `page` and
 * `size` page the sections. Printed, it has the project's cover, header and footer (프로젝트 관리 → 인쇄 양식).
 */
export function DocumentPage() {
  const { type = '' } = useParams()
  return <TypeDocument key={type} type={type} />
}

function TypeDocument({ type }: { type: string }) {
  const { user } = useAuth()
  const { project, bizId: barBizId, bizIn: barBizIn, bizList } = useBiz()
  const projectId = project?.id
  const [scope] = useListScope()
  const bizId = listBizId(scope.biz, barBizId)
  const bizIn = scope.biz === null ? barBizIn : null
  const [params, write] = useAddressParams()
  const baselineId = Number(params.get('baseline')) || null
  const size = pageSizeOf(params.get('size'))
  const asked = Number(params.get('page')) || 1

  const [meta, setMeta] = useState<Meta | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    loadMeta().then(setMeta, () => setError('기본 정보를 불러오지 못했습니다. 새로 고쳐 보세요.'))
  }, [])
  const typeMeta = meta?.itemTypes.find((t) => t.code === type)

  // The rows: the list's own read, or the 기준선's, as the list and the 기준선 list read them.
  const readKey = projectId === undefined || !typeMeta ? null : `${projectId}|${type}|${baselineId ?? ''}`
  const [read, setRead] = useState<Read | null>(null)
  useEffect(() => {
    if (!readKey || projectId === undefined) return
    let live = true
    setError('')
    const got = baselineId !== null
      ? api.get<BaselineList>(baselineItemsPath(projectId, baselineId, type))
        .then((d): Read => ({ key: readKey, items: d.items, links: resolveLinks(d.links, d.ends), frozen: d }))
      : api.get<ListPayload>(`/api/projects/${projectId}/items?type=${encodeURIComponent(type)}`)
        .then((d): Read => ({ key: readKey, items: d.items, links: resolveLinks(d.links, d.ends), frozen: null }))
    got.then((r) => live && setRead(r), (e: unknown) => {
      if (live) setError(e instanceof ApiError ? e.message : '목록을 불러오지 못했습니다. 새로 고쳐 보세요.')
    })
    return () => {
      live = false
    }
  }, [readKey, projectId, type, baselineId])
  const data = read?.key === readKey ? read : null
  const frozen = data?.frozen ?? null

  const templateKey = readKey === null ? null : `${readKey}|${bizId ?? ''}`
  const [template, setTemplate] = useState<{ key: string; t: ResolvedTemplate } | null>(null)
  useEffect(() => {
    if (!templateKey || projectId === undefined) return
    let live = true
    const path = baselineId !== null
      ? baselineTemplatePath(projectId, baselineId, type, bizId)
      : `/api/projects/${projectId}/templates/${encodeURIComponent(type)}?biz=${bizId ?? ''}`
    api.get<ResolvedTemplate>(path).then((t) => live && setTemplate({ key: templateKey, t }), (e: unknown) => {
      if (live) setError(e instanceof ApiError ? e.message : '템플릿을 불러오지 못했습니다. 새로 고쳐 보세요.')
    })
    return () => {
      live = false
    }
  }, [templateKey, projectId, type, baselineId, bizId])
  const tpl = template?.key === templateKey ? template.t : null

  // The print template; the defaults when it cannot be read, so the page still prints.
  const [print, setPrint] = useState<PrintTemplate | null>(null)
  useEffect(() => {
    if (projectId === undefined) return
    let live = true
    api.get<PrintTemplate>(printTemplatePath(projectId)).then((t) => live && setPrint(t), () => live && setPrint(DEFAULT_TEMPLATE))
    return () => {
      live = false
    }
  }, [projectId])

  const baselines = useBaselines(projectId)
  const names = useNames(projectId)
  // 현행 시스템 as the project had them then, for a 기준선; as now, else.
  const withSystem = frozen ? systemsShown(Object.keys(frozen.names.systems).length) : names.systemsShown
  const columns = useMemo(() => {
    if (!meta || !tpl || withSystem === null) return null
    const cols = buildColumns(meta, tpl, type, bizId, { system: withSystem })
    return frozen ? frozenColumns(cols) : cols
  }, [meta, tpl, type, bizId, withSystem, frozen])
  const refIdList = useMemo(() => (data && !frozen && columns ? refIds(data.items, columns) : NO_IDS), [data, frozen, columns])
  const refs = useRefs(projectId, refIdList)
  const ctx = useMemo<CellContext | null>(() => {
    if (!meta || !typeMeta || !data) return null
    if (frozen) return frozenContext(meta, typeMeta.kind, { ...frozen, links: data.links })
    return makeCellContext({ kind: typeMeta.kind, meta, links: data.links, bizList, users: names.users, systems: names.systems, refs })
  }, [meta, typeMeta, data, frozen, bizList, names.users, names.systems, refs])

  // The list's view as it last showed it in this browser, under the address's conditions: the same rows, in its order.
  const view = useMemo(() => scopedView(loadListView(type).view, scope), [type, scope])
  const gapRows = useGapRows(projectId, scope.gap, typeMeta?.code)
  const mine = scope.mine && user ? user.id : null
  const rows = useMemo(() => {
    if (!data || !columns || !ctx || gapRows === undefined) return null
    return splitRows(computeRows(data.items, view, columns, { cells: ctx, bizId, bizIn, mine, only: gapRows?.ids ?? null, parent: scope.parent })).items
  }, [data, columns, ctx, view, bizId, bizIn, mine, gapRows, scope.parent])
  const parts = useMemo(() => {
    if (!columns) return null
    const body = bodyColumn(columns)
    return { body, fields: fieldColumns(applyView(columns, view).columns, body), links: columns.filter((c) => c.kind === 'link') }
  }, [columns, view])
  const pg = useMemo(() => (rows ? pageOf(rows, asked, size) : null), [rows, asked, size])

  const bizName = useCallback(
    (id: number | null) => (id === null ? '업무 없음' : ctx?.bizById.get(id)?.name ?? bizList.find((b) => b.id === id)?.name ?? String(id)),
    [ctx, bizList],
  )
  const bizText = bizId !== null ? bizName(bizId) : scope.biz && scope.biz !== 'all' ? scope.biz.map(bizName).join(', ')
    : bizIn ? bizIn.map(bizName).join(', ') : '전체 업무'
  const vars: DocVars | null = project && typeMeta
    ? { project: project.name, list: typeMeta.label, biz: bizText, baseline: frozen?.baseline.name ?? null, date: today() }
    : null
  const shownTemplate = print ?? DEFAULT_TEMPLATE
  const title = vars ? fillTemplate(shownTemplate.titleFormat, vars) || `${vars.list} 문서` : null
  useDocumentTitle(print && data ? title : null)

  const conditions = useMemo(() => {
    if (!columns || !data) return []
    return listConditions({
      bar: scope.biz === null && bizIn ? bizIn.map(bizName).join(', ') : null,
      scope: scopeConditions(scope, {
        biz: bizName, system: (id) => ctx?.systems.get(id) ?? String(id), gap: gapRows?.label ?? null, parent: (id) => ctx?.refs.get(id)?.code ?? `#${id}`,
      }),
      scopeKeys: scopeKeys(scope), filters: view.filters, columns, items: data.items, cells: ctx,
    })
  }, [columns, data, scope, bizIn, view.filters, ctx, gapRows, bizName])

  if (error) return <ErrorNote className="page">{error}</ErrorNote>
  if (!meta) return null
  if (!typeMeta) return <NotFound />

  const back = new URLSearchParams(params)
  for (const k of OWN) back.delete(k)
  const listPath = `/lists/${encodeURIComponent(type)}${back.toString() ? `?${back}` : ''}`
  const goTo = (change: (p: URLSearchParams) => void) => {
    write((p) => {
      const next = new URLSearchParams(p)
      change(next)
      return next
    })
    document.querySelector('.docview')?.scrollIntoView({ block: 'start' })
  }
  const ready = !!(pg && parts && ctx && print && vars && title)

  return (
    <article className="docview" aria-label={`${typeMeta.label} 문서`}>
      <div className="docbar">
        <Link className="btn" to={listPath}><ArrowLeft />목록으로</Link>
        <span className="meta" aria-label="건수">{pg ? shownText(pg) : '…'}</span>
        <select className="inp sm" aria-label="기준선" value={baselineId ?? ''} title="고른 기준선에 고정한 내용으로 문서를 봅니다."
          onChange={(e) => goTo((p) => {
            if (e.target.value) p.set('baseline', e.target.value)
            else p.delete('baseline')
            p.delete('page')
          })}>
          <option value="">지금 내용</option>
          {baselineId !== null && !baselines?.some((b) => b.id === baselineId) && <option value={baselineId}>{frozen?.baseline.name ?? '기준선'}</option>}
          {baselines?.map((b) => <option key={b.id} value={b.id}>{baselineOption(b)}</option>)}
        </select>
        <select className="inp sm" aria-label="한 번에 보기" value={size} onChange={(e) => goTo((p) => {
          p.set('size', e.target.value)
          p.delete('page')
        })}>
          {PAGE_SIZES.map((s) => <option key={s} value={s}>{s}건씩</option>)}
        </select>
        {pg && pg.pages > 1 && (
          <span className="docpager" role="group" aria-label="쪽">
            <button type="button" className="btn sm" disabled={pg.page <= 1} onClick={() => goTo((p) => p.set('page', String(pg.page - 1)))}>이전</button>
            <span className="meta">{pg.page.toLocaleString('ko-KR')} / {pg.pages.toLocaleString('ko-KR')}</span>
            <button type="button" className="btn sm" disabled={pg.page >= pg.pages} onClick={() => goTo((p) => p.set('page', String(pg.page + 1)))}>다음</button>
          </span>
        )}
        <div className="grow" />
        <button type="button" className="btn primary" disabled={!ready} onClick={() => platform.print()}><Printer />인쇄</button>
      </div>
      {frozen && (
        <p className="docasof" role="status">
          <strong>기준선 {frozen.baseline.name} 기준</strong> · {frozen.baseline.stage.name} · {seoulText(frozen.baseline.createdAt)}에 고정한 내용입니다.
          {frozen.baseline.biz && ` 업무 ${baselineBiz(frozen.baseline)}만 담았습니다.`}
        </p>
      )}
      {!ready ? <Loading>문서를 만드는 중…</Loading> : (
        <DocumentBody type={typeMeta} title={title} vars={vars} print={print} pg={pg} parts={parts} ctx={ctx} conditions={conditions}
          frozen={frozen} hasDocument={tpl?.document === true} />
      )}
    </article>
  )
}

interface Parts {
  body: ColumnDef | null
  fields: ColumnDef[]
  links: ColumnDef[]
}

/** The cover, then the pages: the header and footer repeat on each printed page (a table's head and foot do). */
function DocumentBody({ type, title, vars, print, pg, parts, ctx, conditions, frozen, hasDocument }: {
  type: ItemTypeMeta
  title: string
  vars: DocVars
  print: PrintTemplate
  pg: DocPage<ItemDto>
  parts: Parts
  ctx: CellContext
  conditions: string[]
  frozen: BaselineList | null
  /** The type's items have a co-edited document, which the page links to rather than shows. */
  hasDocument: boolean
}) {
  const header = fillTemplate(print.header, vars) || title
  const footer = fillTemplate(print.footer, vars) || [print.company || vars.project, vars.date].join(' · ')
  const asOf = frozen ? `기준선 ${frozen.baseline.name} 기준` : null
  const range = shownText(pg)
  return (
    <>
      <section className="doccover" aria-label="표지">
        {print.logo && <img className="doclogo" src={logoSrc(print.logo.id)} alt="로고" />}
        {print.company && <p className="doccompany">{print.company}</p>}
        <h2 className="doctitle">{title}</h2>
        {asOf && <p className="docmark">{asOf}</p>}
        <dl className="docfacts">
          <div><dt>프로젝트</dt><dd>{vars.project}</dd></div>
          <div><dt>목록</dt><dd>{vars.list}</dd></div>
          <div><dt>업무</dt><dd>{vars.biz}</dd></div>
          <div>
            <dt>기준선</dt>
            <dd>{frozen ? `${frozen.baseline.name} (${frozen.baseline.stage.name} · ${seoulText(frozen.baseline.createdAt)})` : '없음 (지금 내용)'}</dd>
          </div>
          <div><dt>날짜</dt><dd>{vars.date}</dd></div>
          <div className="wide"><dt>범위</dt><dd>{range}{conditions.length > 0 && ` · ${conditions.join(' · ')}`}</dd></div>
        </dl>
      </section>
      <table className="docframe" role="presentation">
        <thead>
          <tr>
            <td>
              <div className="dochead">
                {print.logo && <img src={logoSrc(print.logo.id)} alt="" />}
                <span>{header}</span>
                {asOf && <strong className="docmark">{asOf}</strong>}
              </div>
            </td>
          </tr>
        </thead>
        <tfoot>
          <tr><td><div className="docfoot">{footer}</div></td></tr>
        </tfoot>
        <tbody>
          <tr>
            <td>
              {pg.items.length === 0 ? (
                <p className="meta docempty">보기 조건에 맞는 행이 없습니다. 목록에서 필터나 업무를 바꿔 보세요.</p>
              ) : (
                <>
                  <nav className="doctoc" aria-label="목차">
                    <h3>목차</h3>
                    <ol start={pg.first}>
                      {pg.items.map((it) => (
                        <li key={it.id}>
                          <a href={`#doc-${it.id}`} onClick={(e) => {
                            e.preventDefault()
                            document.getElementById(`doc-${it.id}`)?.scrollIntoView({ block: 'start' })
                          }}>
                            <span className="tcode">{it.code}</span>{it.name && <> {it.name}</>}
                          </a>
                        </li>
                      ))}
                    </ol>
                  </nav>
                  {pg.items.map((it, i) => (
                    <Section key={it.id} item={it} n={pg.first + i} type={type} parts={parts} ctx={ctx}
                      documentLink={hasDocument ? (frozen ? baselineDocumentPage(frozen.baseline.id, it.id) : `/items/${it.id}`) : null} />
                  ))}
                </>
              )}
            </td>
          </tr>
        </tbody>
      </table>
    </>
  )
}

/** One row: its number, code and name, its text, a table of the view's other fields, and its links as code chips. */
function Section({ item, n, type, parts, ctx, documentLink }: {
  item: ItemDto
  n: number
  type: ItemTypeMeta
  parts: Parts
  ctx: CellContext
  documentLink: string | null
}) {
  const label = [item.code, item.name].filter(Boolean).join(' ')
  const links = parts.links.map((c) => ({ c, ends: linkEnds(c, item, ctx) })).filter((l) => l.ends.length > 0)
  return (
    <section id={`doc-${item.id}`} className="docsec" aria-label={label}>
      <h3>
        <span className="docnum">{n}.</span>
        <Link className="tcode" to={`/items/${item.id}`}>{item.code}</Link>
        {item.name && <span>{item.name}</span>}
        {documentLink && <Link className="btn ghost sm docopen" to={documentLink}>문서 보기</Link>}
      </h3>
      {parts.body && (
        <div className="docbody">
          <Value col={parts.body} item={item} ctx={ctx} />
        </div>
      )}
      {parts.fields.length > 0 && (
        <table className="docfields" aria-label={`${item.code} ${type.label} 항목`}>
          <tbody>
            {fieldRows(parts.fields).map((row) => (
              <tr key={row[0].key}>
                {row.map((c) => (
                  <Field key={c.key} col={c} item={item} ctx={ctx} span={row.length === 1 ? 3 : 1} />
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {links.length > 0 && (
        <dl className="doclinks" aria-label={`${item.code} 연결`}>
          {links.map(({ c, ends }) => (
            <div key={c.key}>
              <dt>{c.label}</dt>
              <dd>{ends.map((e) => <Chip key={e.id} end={e} ctx={ctx} />)}</dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  )
}

function Field({ col, item, ctx, span }: { col: ColumnDef; item: ItemDto; ctx: CellContext; span: number }) {
  return (
    <>
      <th scope="row">{col.label}</th>
      <td colSpan={span}><Value col={col} item={item} ctx={ctx} /></td>
    </>
  )
}

/** A cell's value: rich text in the read-only editor, long text as written, the rest as the list shows it. */
function Value({ col, item, ctx }: { col: ColumnDef; item: ItemDto; ctx: CellContext }) {
  const text = cellText(col, item, ctx)
  if (col.fieldType === 'RICH_TEXT' && !isEmpty(rawValue(col, item))) {
    return <RichBody doc={docOf(rawValue(col, item))} text={text} label={`${item.code} ${col.label}`} editable={false} />
  }
  if (text === '') return <span className="docnone">(빈 값)</span>
  return wideField(col) ? <span className="doclong">{text}</span> : <>{text}</>
}

/** A link's other end by its code: it opens the item, unless a 기준선 holds it only by its label and it is gone now. */
function Chip({ end, ctx }: { end: ItemLabel; ctx: CellContext }) {
  const title = end.name ?? undefined
  if (ctx.outside?.get(end.id) === false) return <span className="docchip gone" title={title}>{end.code}</span>
  return <Link className="docchip" to={`/items/${end.id}`} title={title}>{end.code}</Link>
}
