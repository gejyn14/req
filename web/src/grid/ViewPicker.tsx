import { Check, ChevronDown, Plus } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { api, ApiError } from '../api/http'
import { ConfirmDialog, Dialog } from '../ui/Dialog'
import { Popup } from '../ui/Popup'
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
const failed = (e: unknown) => (e instanceof ApiError ? e.message : '뷰를 저장하지 못했습니다. 잠시 뒤 다시 해 보세요.')

/**
 * 뷰: the default view, my views and the views shared with an 업무, in one menu that ends with 새 뷰 만들기. 저장 writes
 * the changes into the chosen view (when the user may change it), 새 뷰 만들기 saves them under a name (shared with the
 * selected 업무 by its BA or ADMIN).
 */
export function ViewPicker({ projectId, type, user, biz, bizList, viewId, view, onPick, notify }: ViewPickerProps) {
  const [views, setViews] = useState<SavedView[] | null>(null)
  const [naming, setNaming] = useState<{ name: string; shared: boolean } | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [busy, setBusy] = useState(false)
  const [open, setOpen] = useState(false)
  const button = useRef<HTMLButtonElement>(null)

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
    notify(`'${v.name}' 뷰를 저장했습니다.`)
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
      notify(`'${v.name}' 뷰를 만들었습니다.`)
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
    notify(`'${selected.name}' 뷰를 삭제했습니다.`)
    return null
  }

  const pick = (v: SavedView | null) => {
    setOpen(false)
    onPick(v ? v.id : null, v ? normalizeView(v.config) : DEFAULT_VIEW)
  }
  const option = (v: SavedView | null, label: string) => {
    const on = (v?.id ?? null) === (selected?.id ?? null)
    return (
      <button key={v?.id ?? 0} type="button" role="menuitemradio" aria-checked={on} className={on ? 'mitem mcheck on' : 'mitem mcheck'} onClick={() => pick(v)}>
        <span>{on ? <Check aria-hidden="true" /> : <span className="mchecknone" />}<span>{label}</span></span>
      </button>
    )
  }

  return (
    <div className="viewpicker">
      <button ref={button} type="button" className="btn" aria-haspopup="menu" aria-expanded={open} disabled={!views}
        title="이 목록을 보는 방법(열, 정렬, 필터, 묶기)을 이름 붙여 저장해 둔 것입니다." onClick={() => setOpen(!open)}>
        {selected ? selected.name : '기본 뷰'}<ChevronDown />
      </button>
      {open && button.current && (
        <Popup label="뷰" role="menu" anchor={button.current} width={260} trigger={button.current} className="colmenu" onClose={() => setOpen(false)}>
          {option(null, '기본 뷰')}
          {mine.length > 0 && <><div className="msep" role="separator" /><div className="mgroup" role="presentation">내 뷰</div></>}
          {mine.map((v) => option(v, v.name))}
          {shared.length > 0 && <><div className="msep" role="separator" /><div className="mgroup" role="presentation">업무 뷰</div></>}
          {shared.map((v) => option(v, `${bizName(v.bizId!)} · ${v.name}`))}
          <div className="msep" role="separator" />
          <button type="button" role="menuitem" className="mitem mcheck" title="지금 보는 열, 정렬, 필터, 묶기를 이름 붙여 저장합니다." onClick={() => {
            setOpen(false)
            setNaming({ name: '', shared: false })
          }}><span><Plus aria-hidden="true" />새 뷰 만들기</span></button>
          {selected?.editable && (
            <button type="button" role="menuitem" className="mitem" onClick={() => {
              setOpen(false)
              setDeleting(true)
            }}><span>'{selected.name}' 뷰 삭제</span></button>
          )}
        </Popup>
      )}
      {changed && <span className="meta" title="저장하지 않은 뷰 변경이 있습니다">변경됨</span>}
      {selected?.editable && changed && <button type="button" className="btn sm" disabled={busy} onClick={save}>저장</button>}
      {naming && (
        <Dialog title="새 뷰 만들기" note="지금 보는 열, 정렬, 필터, 묶기를 이 이름으로 저장합니다." onClose={() => setNaming(null)}>
          <form className="viewname" onSubmit={create}>
            <input className="inp" aria-label="뷰 이름" placeholder="뷰 이름" maxLength={100} value={naming.name}
              onChange={(e) => setNaming({ ...naming, name: e.target.value })} />
            {canShare && (
              <label className="findopt">
                <input type="checkbox" checked={naming.shared} onChange={(e) => setNaming({ ...naming, shared: e.target.checked })} />
                {biz!.name} 업무와 공유
              </label>
            )}
            <div className="mactions">
              <div className="grow" />
              <button type="button" className="btn" onClick={() => setNaming(null)}>취소</button>
              <button type="submit" className="btn primary" disabled={busy || naming.name.trim() === ''}>만들기</button>
            </div>
          </form>
        </Dialog>
      )}
      {deleting && selected && (
        <ConfirmDialog title={`'${selected.name}' 뷰를 삭제할까요?`} note={selected.bizId !== null ? '이 업무의 모든 사람에게서 사라집니다.' : '나에게서만 사라집니다. 목록의 항목은 그대로 있습니다.'}
          submitLabel="삭제" onConfirm={remove} onClose={() => setDeleting(false)} />
      )}
    </div>
  )
}
