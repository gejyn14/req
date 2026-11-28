import { useEffect, useState, type FormEvent } from 'react'
import { api, ApiError } from '../api/http'
import { ConfirmDialog } from '../ui/Dialog'
import type { SessionUser } from '../api/types'
import type { BizItem } from '../biz/BizContext'
import { DEFAULT_VIEW, normalizeView, type ViewState } from './viewModel'

/** A saved view (req.view.SavedView): personal (ownerId) or shared with one 업무 (bizId). */
export interface SavedView {
  id: number
  type: string
  name: string
  ownerId: number | null
  bizId: number | null
  config: unknown
  createdBy: number
  updatedAt: string
  editable: boolean
}

export interface ViewPickerProps {
  projectId: number
  type: string
  user: SessionUser
  /** The top-bar 업무: a new view may be shared with it. */
  biz: BizItem | null
  bizList: BizItem[]
  viewId: number | null
  view: ViewState
  onPick: (viewId: number | null, view: ViewState) => void
  notify: (text: string) => void
}

const same = (a: ViewState, b: ViewState) => JSON.stringify(a) === JSON.stringify(b)
const failed = (e: unknown) => (e instanceof ApiError ? e.message : '보기를 저장하지 못했습니다. 잠시 뒤 다시 해 보세요.')

/**
 * 보기: the default view, my views and the views shared with an 업무. 저장 writes the changes into the chosen view
 * (when the user may change it), 새 보기 saves them under a name (shared with the selected 업무 by its BA or ADMIN).
 */
export function ViewPicker({ projectId, type, user, biz, bizList, viewId, view, onPick, notify }: ViewPickerProps) {
  const [views, setViews] = useState<SavedView[] | null>(null)
  const [naming, setNaming] = useState<{ name: string; shared: boolean } | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let live = true
    setViews(null)
    api.get<SavedView[]>(`/api/projects/${projectId}/views?type=${type}`).then((v) => live && setViews(v), () => live && setViews([]))
    return () => {
      live = false
    }
  }, [projectId, type])

  const selected = views?.find((v) => v.id === viewId) ?? null
  // A view deleted elsewhere: what it showed stays, as the default view changed.
  useEffect(() => {
    if (views && viewId !== null && !selected) onPick(null, view)
  }, [views, viewId, selected])

  const changed = !same(view, selected ? normalizeView(selected.config) : DEFAULT_VIEW)
  const canShare = biz !== null && (user.role === 'ADMIN' || (user.role === 'BA' && user.bizIds.includes(biz.id)))
  const bizName = (id: number) => bizList.find((b) => b.id === id)?.name ?? `#${id}`
  const mine = views?.filter((v) => v.ownerId !== null) ?? []
  const shared = views?.filter((v) => v.bizId !== null) ?? []

  const run = async (f: () => Promise<void>) => {
    setBusy(true)
    try {
      await f()
    } catch (e) {
      notify(failed(e))
    } finally {
      setBusy(false)
    }
  }

  const save = () => run(async () => {
    if (!selected) return
    const v = await api.patch<SavedView>(`/api/views/${selected.id}`, { config: view })
    setViews((list) => list?.map((x) => (x.id === v.id ? v : x)) ?? [v])
    notify(`'${v.name}' 보기를 저장했습니다.`)
  })

  const create = (e: FormEvent) => {
    e.preventDefault()
    if (!naming || naming.name.trim() === '') return
    void run(async () => {
      const v = await api.post<SavedView>(`/api/projects/${projectId}/views?type=${type}`, {
        name: naming.name.trim(), bizId: naming.shared && biz ? biz.id : null, config: view,
      })
      setViews((list) => [...(list ?? []), v])
      setNaming(null)
      onPick(v.id, view)
      notify(`'${v.name}' 보기를 만들었습니다.`)
    })
  }

  const remove = async () => {
    if (!selected) return null
    try {
      await api.del(`/api/views/${selected.id}`)
    } catch (e) {
      return failed(e)
    }
    setViews((list) => list?.filter((x) => x.id !== selected.id) ?? [])
    onPick(null, view)
    notify(`'${selected.name}' 보기를 삭제했습니다.`)
    return null
  }

  return (
    <div className="viewpicker">
      <select className="sel" aria-label="보기" value={selected ? String(selected.id) : ''} disabled={!views}
        onChange={(e) => {
          const v = views?.find((x) => String(x.id) === e.target.value)
          onPick(v ? v.id : null, v ? normalizeView(v.config) : DEFAULT_VIEW)
        }}>
        <option value="">기본 보기</option>
        {mine.length > 0 && (
          <optgroup label="내 보기">{mine.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</optgroup>
        )}
        {shared.length > 0 && (
          <optgroup label="업무 보기">{shared.map((v) => <option key={v.id} value={v.id}>{bizName(v.bizId!)} · {v.name}</option>)}</optgroup>
        )}
      </select>
      {changed && <span className="meta" title="저장하지 않은 보기 변경이 있습니다">변경됨</span>}
      {selected?.editable && changed && <button type="button" className="btn sm" disabled={busy} onClick={save}>저장</button>}
      {naming ? (
        <form className="viewname" onSubmit={create}>
          <input className="inp" aria-label="보기 이름" placeholder="보기 이름" maxLength={100} autoFocus value={naming.name}
            onChange={(e) => setNaming({ ...naming, name: e.target.value })}
            onKeyDown={(e) => e.key === 'Escape' && setNaming(null)} />
          {canShare && (
            <label className="findopt">
              <input type="checkbox" checked={naming.shared} onChange={(e) => setNaming({ ...naming, shared: e.target.checked })} />
              {biz!.name} 업무와 공유
            </label>
          )}
          <button type="submit" className="btn primary sm" disabled={busy || naming.name.trim() === ''}>만들기</button>
          <button type="button" className="btn ghost sm" onClick={() => setNaming(null)}>취소</button>
        </form>
      ) : (
        <button type="button" className="btn sm" onClick={() => setNaming({ name: '', shared: false })}>새 보기</button>
      )}
      {selected?.editable && (
        <button type="button" className="btn ghost sm" disabled={busy} onClick={() => setDeleting(true)}>삭제</button>
      )}
      {deleting && selected && (
        <ConfirmDialog title={`'${selected.name}' 보기를 삭제할까요?`} note={selected.bizId !== null ? '이 업무의 모든 사람에게서 사라집니다.' : '나에게서만 사라집니다. 목록의 항목은 그대로 있습니다.'}
          submitLabel="삭제" onConfirm={remove} onClose={() => setDeleting(false)} />
      )}
    </div>
  )
}
