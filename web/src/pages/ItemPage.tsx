import { useEffect, useState } from 'react'
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router'
import { OwnerPage } from '../ab/OwnerPage'
import { GoalHome } from '../ab/GoalHome'
import { fromSearch, postPageView } from '../ab/pageViews'
import { useVariant } from '../ab/useVariant'
import { api, ApiError } from '../api/http'
import type { ItemDto } from '../api/types'
import { useBiz } from '../biz/BizContext'
import { loadMeta, type Meta } from '../meta'
import type { CommentCompose } from '../panels/CommentsTab'
import { DetailPanel, isDetailTab, type DetailTab } from '../panels/DetailPanel'
import { ListStore } from '../sync/ListStore'
import { useSync } from '../sync/SyncContext'
import { NotFound } from '../ui/NotFound'
import { ErrorNote, Loading } from '../ui/State'
import { useDocumentTitle } from '../ui/title'
import type { ItemPageState } from './openDetail'

/** /items/:id — one item on its own page (or window), live: a store of that item alone, never its whole list. */
export function ItemPage() {
  const { id = '' } = useParams()
  return <ItemPageBody key={id} itemId={Number(id)} />
}

function ItemPageBody({ itemId }: { itemId: number }) {
  const { project } = useBiz()
  const socket = useSync()
  const navigate = useNavigate()
  const [meta, setMeta] = useState<Meta | null>(null)
  const [type, setType] = useState<string | null>(null)
  const [title, setTitle] = useState<string | null>(null)
  useDocumentTitle(title)
  const [error, setError] = useState<string | null>(null)
  /** No item by this id, live or deleted: 없는 화면. */
  const [missing, setMissing] = useState(false)
  // Opened by keymap.comment in another item's 하위 항목: 댓글, with a composer for that cell. From a list (openDetail.ts):
  // what the drawer was asked to show.
  const location = useLocation()
  const state = location.state as (Partial<ItemPageState> & { comment?: CommentCompose }) | null
  const opened = state?.comment
  // Or by a comment hit of the search, or a notification of the bell (?tab=comments, ?tab=document), a 기준선 document (?tab=baseline), a change that flagged an item (?tab=history), or the tab the
  // address kept (any tab: a tab picked writes itself there, so a reload or a copied address opens it again).
  const [params, setParams] = useSearchParams()
  const asked = params.get('tab')
  const askedTab = isDetailTab(asked) ? asked : null
  // A document hit of the search: its 문서 tab.
  const [tab, setTab] = useState<DetailTab | null>(opened || state?.tab === 'comments' || askedTab === 'comments' ? 'comments'
    : state?.tab === 'document' || askedTab === 'document' ? 'document' : askedTab ?? state?.tab ?? null)
  // Every visit that asks, even to the URL already shown.
  useEffect(() => {
    if (askedTab) setTab(askedTab)
  }, [askedTab, location.key])
  // A note of the bell on a thread of the document's text: that thread, shown on 문서.
  const thread = Number(params.get('thread')) || undefined
  // 질문 N of the 개발 명세: the open threads of that field (or `_row`) on 댓글.
  const openAt = askedTab === 'comments' ? params.get('open') ?? undefined : undefined
  const [comment, setComment] = useState(opened)
  // B: a 화면 or 업무 규칙 opens as the place its requirements are written, unless the detail is asked for (상세 정보, a tab).
  const b = useVariant() === 'B'
  const ownerView = b && (type === 'SCREEN' || type === 'RULE' || type === 'GOAL') && !params.has('view') && !askedTab && !state?.tab && !opened
  // One page view once the type tells which page this is; one the search opened counts as the search's (usePageViews).
  const searched = fromSearch(state)
  useEffect(() => {
    if (type && !searched) postPageView(ownerView ? 'owner' : 'item')
  }, [type, ownerView])
  useEffect(() => {
    loadMeta().then(setMeta, () => setError('기본 정보를 불러오지 못했습니다. 새로 고쳐 보세요.'))
  }, [])
  useEffect(() => {
    if (!Number.isInteger(itemId) || itemId <= 0) {
      setMissing(true)
      return
    }
    let live = true
    api.get<ItemDto>(`/api/items/${itemId}`).then(
      (it) => {
        if (!live) return
        setType(it.type)
        setTitle([it.code, it.name].filter(Boolean).join(' '))
      },
      (e) => {
        if (!live) return
        if (e instanceof ApiError && e.status === 404) setMissing(true)
        else setError(e instanceof ApiError ? e.message : '항목을 불러오지 못했습니다. 새로 고쳐 보세요.')
      },
    )
    return () => {
      live = false
    }
  }, [itemId])
  const projectId = project?.id
  const [store, setStore] = useState<ListStore | null>(null)
  useEffect(() => {
    if (!socket || !type || projectId === undefined || ownerView) return
    const s = new ListStore({ project: projectId, type, itemId, socket, api })
    setStore(s)
    void s.load()
    return () => {
      s.dispose()
      setStore(null)
    }
  }, [socket, type, projectId, itemId, ownerView])

  if (missing) return <NotFound />
  if (error) return <ErrorNote className="page">{error}</ErrorNote>
  if (ownerView && projectId !== undefined) {
    return type === 'GOAL' ? <GoalHome projectId={projectId} goalId={itemId} /> : <OwnerPage projectId={projectId} ownerId={itemId} />
  }
  if (!store || !meta || projectId === undefined) return <Loading />
  return (
    <div className="page itempage">
      <DetailPanel mode="page" store={store} itemId={itemId} meta={meta} projectId={projectId} tab={tab} comment={comment} thread={thread} openAt={openAt}
        traceRoot={state?.traceRoot} traceKey={state?.traceKey}
        onTab={(t) => {
          setTab(t)
          setComment(undefined)
          // what the address asked of the tab it leaves (a thread, the open questions of a field) is not asked again
          setParams((p) => {
            const next = new URLSearchParams(p)
            if (next.get('tab') !== t) {
              next.delete('thread')
              next.delete('open')
            }
            next.set('tab', t)
            return next
          }, { replace: true, state: location.state })
        }}
        onOpen={(ref, c) => navigate(`/items/${ref.id}`, c ? { state: { comment: c } } : undefined)} />
    </div>
  )
}
