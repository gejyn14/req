import * as decoding from 'lib0/decoding'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link, useParams } from 'react-router'
import * as Y from 'yjs'
import { api, ApiError } from '../api/http'
import { resolveLinks } from '../api/links'
import type { ResolvedTemplate } from '../api/types'
import { useBiz } from '../biz/BizContext'
import { DocEditor } from '../doc/DocEditor'
import { IoTable } from '../doc/IoView'
import { FrozenDrawing } from '../drawing/DrawingPreview'
import { buildColumns, tableColumns } from '../grid/columns'
import { loadMeta, type Meta } from '../meta'
import { DrawingViewContext, type DrawingViewRenderer } from '../richtext/drawingView'
import { IoViewContext, type IoViewRenderer } from '../richtext/ioView'
import { ErrorNote, Loading } from '../ui/State'
import {
  baselineChildrenPath, baselineDiffPath, baselineDocumentPath, baselineTemplatePath, type BaselineDiff, type BaselineList,
} from './api'
import { frozenColumns, frozenContext } from './FrozenStore'
import '../doc/doc.css'
import './baseline.css'

/** The document the updates a baseline keeps make (req.doc.YProtocol#updates: a count, then each update's bytes). */
export function keptDocument(bytes: Uint8Array): Y.Doc {
  const doc = new Y.Doc()
  const d = decoding.createDecoder(bytes)
  const n = decoding.readVarUint(d)
  Y.transact(doc, () => {
    for (let i = 0; i < n; i++) Y.applyUpdate(doc, decoding.readVarUint8Array(d))
  })
  return doc
}

const errorText = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback)

/** A 화면's IO 항목 as the baseline holds them, drawn with the IO template it was taken with. */
interface KeptRows {
  list: BaselineList
  template: ResolvedTemplate
}

/**
 * /baselines/:bid/items/:id — one item's document as a 기준선 keeps it: read only, its drawing and IO views drawn with
 * the IO 항목 the baseline holds, and a link to compare it with now.
 */
export function BaselineDocumentPage() {
  const { bid = '', id = '' } = useParams()
  const baselineId = Number(bid)
  const itemId = Number(id)
  const { project } = useBiz()
  const projectId = project?.id
  const [meta, setMeta] = useState<Meta | null>(null)
  useEffect(() => {
    loadMeta().then(setMeta, () => {})
  }, [])
  const [diff, setDiff] = useState<BaselineDiff | null>(null)
  const [doc, setDoc] = useState<Y.Doc | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    if (projectId === undefined) return
    let live = true
    let made: Y.Doc | null = null
    setError('')
    Promise.all([
      api.get<BaselineDiff>(baselineDiffPath(itemId, baselineId)),
      api.get<Blob>(baselineDocumentPath(projectId, baselineId, itemId)).then(async (b) => keptDocument(new Uint8Array(await b.arrayBuffer()))),
    ]).then(([d, y]) => {
      made = y
      if (!live) return y.destroy()
      setDiff(d)
      setDoc(y)
    }, (e) => live && setError(errorText(e, '기준선 문서를 불러오지 못했습니다. 새로 고쳐 보세요.')))
    return () => {
      live = false
      made?.destroy()
    }
  }, [projectId, baselineId, itemId])

  const item = diff?.before ?? null
  const childType = meta?.itemTypes.find((t) => t.parent === item?.type)
  const [rows, setRows] = useState<KeptRows | null>(null)
  useEffect(() => {
    if (projectId === undefined || !item || !childType) return
    let live = true
    Promise.all([
      api.get<BaselineList>(baselineChildrenPath(projectId, baselineId, childType.code, item.id)),
      api.get<ResolvedTemplate>(baselineTemplatePath(projectId, baselineId, childType.code, item.bizId)),
    ]).then(([list, template]) => live && setRows({ list, template }), () => {})
    return () => {
      live = false
    }
  }, [projectId, baselineId, item, childType])

  const io = useMemo(() => {
    if (!meta || !rows || !childType) return null
    const columns = tableColumns(frozenColumns(buildColumns(meta, rows.template, childType.code, item?.bizId ?? null)))
    const ctx = frozenContext(meta, childType.kind, { ...rows.list, links: resolveLinks(rows.list.links, rows.list.ends) })
    return { columns, ctx, byId: new Map(rows.list.items.map((r) => [r.id, r])), label: childType.label }
  }, [meta, rows, childType, item])
  const ioView = useCallback<IoViewRenderer>((screenId) => {
    if (!item || (screenId !== null && screenId !== item.id)) return <p className="meta">다른 화면의 IO 항목은 그 화면의 기준선 문서에서 봅니다.</p>
    if (!io) return <Loading>IO 항목을 불러오는 중…</Loading>
    return (
      <>
        <div className="rtiohead" contentEditable={false}><span>{item.code} {io.label} {io.byId.size.toLocaleString('ko-KR')}건</span></div>
        <IoTable label={io.label} rows={rows!.list.items} cols={io.columns} ctx={io.ctx} />
      </>
    )
  }, [item, io, rows])
  const drawingView = useCallback<DrawingViewRenderer>(
    (d) => (d && item && io ? <FrozenDrawing doc={d} screen={item} rows={io.byId} /> : <Loading>화면 그림을 불러오는 중…</Loading>),
    [item, io],
  )

  if (error) return <ErrorNote>{error}</ErrorNote>
  if (!diff || !doc || !item) return <p className="meta">기준선 문서를 여는 중…</p>
  const b = diff.baseline
  return (
    <section className="page bdocpage" aria-label={`${item.code} 문서 (기준선)`}>
      <header className="frozenbar">
        <h2><span className="tcode">{item.code}</span> {item.name}</h2>
        <span className="pill">기준선 · {b.name} · {b.stage.name}</span>
        <span className="meta">읽기 전용</span>
        <div className="grow" />
        <Link className="btn" to={`/baselines/${b.id}/lists/${item.type}`}>기준선 목록</Link>
        <Link className="btn" to={`/items/${item.id}?tab=baseline`}>지금과 비교</Link>
      </header>
      <IoViewContext.Provider value={ioView}>
        <DrawingViewContext.Provider value={drawingView}>
          <div className="bdocbody"><DocEditor doc={doc} editable={false} label="문서 (기준선)" projectId={projectId} asOf={b.createdAt} /></div>
        </DrawingViewContext.Provider>
      </IoViewContext.Provider>
    </section>
  )
}
