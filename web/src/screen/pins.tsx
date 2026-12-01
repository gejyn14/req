import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { api, ApiError } from '../api/http'
import type { BatchResult } from '../api/types'
import { useAuth } from '../auth/AuthContext'
import { commentApi } from '../comments/api'
import { ThreadCard } from '../comments/Thread'
import type { ThreadView } from '../comments/types'
import { canCreate, canEdit } from '../permissions'
import { ErrorNote } from '../ui/State'
import { useNames } from '../useLookups'
import type { OwnerPageData } from '../ab/api'

/** Where on a screen (req.screen.ScreenPinService.Spot): the element clicked and where in it, or only the page spot. */
export interface Spot {
  version: number
  page: string
  selector: string | null
  fx: number | null
  fy: number | null
  x: number
  y: number
}

/** A pin and what it holds: a requirement (itemId) or a comment thread (threadId). */
export interface ScreenPin extends Spot {
  id: number
  itemId: number | null
  itemType: string | null
  code: string | null
  name: string | null
  status: string | null
  threadId: number | null
  createdBy: number
}

export const screenPinApi = {
  list: (screenId: number) => api.get<ScreenPin[]>(`/api/items/${screenId}/screen-pins`),
  place: (screenId: number, itemId: number, spot: Spot) => api.put<ScreenPin>(`/api/items/${screenId}/screen-pins/items/${itemId}`, spot),
  comment: (screenId: number, spot: Spot, body: string) =>
    api.post<{ pin: ScreenPin; thread: ThreadView }>(`/api/items/${screenId}/screen-pins/comments`, { spot, body }),
  move: (pinId: number, spot: Spot) => api.put<ScreenPin>(`/api/screen-pins/${pinId}`, spot),
  remove: (pinId: number) => api.del<{ ok: boolean }>(`/api/screen-pins/${pinId}`),
}

export type PinKind = '요청' | '명세' | '댓글'
export const PIN_COLOR: Record<PinKind, string> = { 요청: '#e8590c', 명세: '#1971c2', 댓글: '#7048e8' }
export const pinKind = (p: ScreenPin): PinKind => (p.threadId !== null ? '댓글' : p.itemType === 'BIZ_REQ' ? '요청' : '명세')

const errorText = (e: unknown) => (e instanceof ApiError ? e.message : '핀을 처리하지 못했습니다. 잠시 뒤 다시 해 보세요.')

/** What a click on the screen is for: a new pin, the spot of a requirement listed beside it, or moving a pin. */
export type Picking = { for: 'new' } | { for: 'item'; itemId: number; label: string } | { for: 'move'; pinId: number }

/** The screen's pins and what the screen page is doing with them; shared by the frame and the lists beside it. */
export function usePins(screenId: number | null) {
  const [pins, setPins] = useState<ScreenPin[]>([])
  // The screen has HTML to pick spots on.
  const [ready, setReady] = useState(false)
  const [hover, setHover] = useState<number | null>(null)
  const [selected, setSelected] = useState<number | null>(null)
  const [picking, setPicking] = useState<Picking | null>(null)
  const [spot, setSpot] = useState<Spot | null>(null)
  const [focus, setFocus] = useState<{ id: number; seq: number } | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    if (screenId !== null) await screenPinApi.list(screenId).then(setPins, (e) => setError(errorText(e)))
  }, [screenId])
  useEffect(() => {
    void load()
  }, [load])

  const numbers = useMemo(() => new Map(pins.map((p, i) => [p.id, i + 1])), [pins])
  const ofItem = useMemo(() => new Map(pins.filter((p) => p.itemId !== null).map((p) => [p.itemId as number, p])), [pins])
  const ofThread = useMemo(() => new Map(pins.filter((p) => p.threadId !== null).map((p) => [p.threadId as number, p])), [pins])

  /** Opens the pin: its page in the frame, scrolled to it, and its bar above the frame. */
  const show = useCallback((id: number) => {
    setSelected(id)
    setSpot(null)
    setFocus({ id, seq: Date.now() })
  }, [])

  const pick = useCallback((p: Picking | null) => {
    setPicking(p)
    setSpot(null)
    setError(null)
    if (p) setSelected(null)
  }, [])

  const onSpot = useCallback(async (s: Spot) => {
    const p = picking
    setPicking(null)
    if (!p) return
    if (p.for === 'new') {
      setSpot(s)
      return
    }
    if (screenId === null) return
    try {
      const pin = p.for === 'item' ? await screenPinApi.place(screenId, p.itemId, s) : await screenPinApi.move(p.pinId, s)
      await load()
      setSelected(pin.id)
    } catch (e) {
      setError(errorText(e))
    }
  }, [picking, screenId, load])

  return { pins, numbers, ofItem, ofThread, ready, setReady, hover, setHover, selected, setSelected, picking, pick, spot, setSpot, focus, show, onSpot, error, setError, load }
}
export type Pins = ReturnType<typeof usePins>

/** A requirement's pin beside its row: its number (hover shows it on the screen, a click opens it), or 위치 to place one. */
export function PinBadge({ pins, itemId, label, mayPlace }: { pins: Pins; itemId: number; label: string; mayPlace: boolean }) {
  const pin = pins.ofItem.get(itemId)
  if (!pin) {
    if (!mayPlace || !pins.ready) return null
    const on = pins.picking?.for === 'item' && pins.picking.itemId === itemId
    return (
      <button type="button" className="pinadd" aria-pressed={on} title="화면에서 이 항목의 위치를 찍습니다"
        onClick={() => pins.pick(on ? null : { for: 'item', itemId, label })}>
        위치
      </button>
    )
  }
  return <PinDot pins={pins} pin={pin} />
}

export function PinDot({ pins, pin }: { pins: Pins; pin: ScreenPin }) {
  const n = pins.numbers.get(pin.id)
  return (
    <button type="button" className={`pindot${pins.hover === pin.id || pins.selected === pin.id ? ' on' : ''}`}
      style={{ background: PIN_COLOR[pinKind(pin)] }} aria-label={`화면의 ${n}번 핀 보기`}
      onMouseEnter={() => pins.setHover(pin.id)} onMouseLeave={() => pins.setHover(null)} onClick={() => pins.show(pin.id)}>
      {n}
    </button>
  )
}

/**
 * Above the frame: what to click while picking, what to put on a new spot (a comment, a new 요청 or 명세, or one already
 * written here), or the opened pin with 열기, 옮기기 and 빼기.
 */
export function PinBar({ projectId, data, pins, onChanged }: { projectId: number; data: OwnerPageData; pins: Pins; onChanged: () => void }) {
  const { user } = useAuth()
  const { owner } = data
  const [what, setWhat] = useState<PinKind | '있는 항목'>('댓글')
  const [text, setText] = useState('')
  const [chosen, setChosen] = useState('')
  const [busy, setBusy] = useState(false)

  const unpinned = [
    ...data.specs.map((s) => ({ id: s.id, label: `명세 ${s.alias ?? s.code} ${s.name ?? ''}` })),
    ...data.requests.map((r) => ({ id: r.id, label: `요청 ${r.code} ${r.name ?? ''}` })),
  ].filter((o) => !pins.ofItem.has(o.id))
  const may = {
    요청: !!user && canCreate(user, 'BIZ_REQ', owner.bizId),
    명세: !!user && canCreate(user, 'BA_REQ', owner.bizId),
  }

  const run = async (action: () => Promise<void>) => {
    if (busy) return
    setBusy(true)
    pins.setError(null)
    try {
      await action()
    } catch (e) {
      pins.setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }

  const create = async (type: 'BIZ_REQ' | 'BA_REQ', name: string, spot: Spot) => {
    const values: Record<string, unknown> = { name, ownerItem: owner.id }
    if (owner.bizId !== null) values.biz = owner.bizId
    const r = await api.post<BatchResult>(`/api/projects/${projectId}/batch`, { creates: [{ type, values }] })
    const id = r.createdIds[0]
    if (id == null) throw new ApiError(400, 'REJECTED', r.rejected[0]?.message ?? '만들지 못했습니다. 잠시 뒤 다시 해 보세요.')
    return (await screenPinApi.place(owner.id, id, spot)).id
  }

  const save = (spot: Spot) => run(async () => {
    const t = text.trim()
    let id: number
    if (what === '댓글') id = (await screenPinApi.comment(owner.id, spot, t)).pin.id
    else if (what === '요청') id = await create('BIZ_REQ', t, spot)
    else if (what === '명세') id = await create('BA_REQ', t, spot)
    else id = (await screenPinApi.place(owner.id, Number(chosen), spot)).id
    setText('')
    setChosen('')
    await pins.load()
    pins.show(id)
    onChanged()
  })

  let body: ReactNode = null
  if (pins.picking) {
    const p = pins.picking
    const target = p.for === 'new' ? '핀을 꽂을 곳을' : p.for === 'item' ? `${p.label}의 위치를` : `${pins.numbers.get(p.pinId)}번 핀을 옮길 곳을`
    body = (
      <>
        <span>화면에서 {target} 누르세요. Esc를 누르면 그만둡니다.</span>
        <button type="button" className="btn ghost sm" onClick={() => pins.pick(null)}>그만두기</button>
      </>
    )
  } else if (pins.spot) {
    const spot = pins.spot
    const kinds = (['댓글', '요청', '명세', '있는 항목'] as const).filter((k) => k === '댓글' || (k === '있는 항목' ? unpinned.length > 0 : may[k]))
    const ready = what === '있는 항목' ? chosen !== '' : text.trim() !== ''
    body = (
      <form className="pinform" onSubmit={(e) => {
        e.preventDefault()
        if (ready) void save(spot)
      }}>
        <div className="pinkinds" role="group" aria-label="꽂을 것">
          {kinds.map((k) => (
            <button key={k} type="button" className="btn ghost sm" aria-pressed={what === k} onClick={() => setWhat(k)}>{k}</button>
          ))}
        </div>
        {what === '있는 항목' ? (
          <select className="sel" aria-label="꽂을 항목" value={chosen} onChange={(e) => setChosen(e.target.value)}>
            <option value="">항목을 고르세요</option>
            {unpinned.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
          </select>
        ) : (
          <input className="inp" autoFocus aria-label={what === '댓글' ? '댓글' : `새 ${what} 제목`} value={text} onChange={(e) => setText(e.target.value)}
            placeholder={what === '댓글' ? '이 자리에 남길 말' : `새 ${what} 제목. 내용은 열어서 씁니다.`} />
        )}
        <button type="submit" className="btn sm primary" disabled={busy || !ready}>{busy ? '꽂는 중…' : '꽂기'}</button>
        <button type="button" className="btn ghost sm" onClick={() => pins.setSpot(null)}>취소</button>
      </form>
    )
  } else if (pins.selected !== null) {
    const pin = pins.pins.find((p) => p.id === pins.selected)
    if (pin) {
      const kind = pinKind(pin)
      const mayChange = !!user && (canEdit(user, 'SCREEN', owner.bizId, -1) || pin.createdBy === user.id || pin.itemId !== null)
      body = (
        <>
          <PinDot pins={pins} pin={pin} />
          <span className="meta">{kind}</span>
          {pin.itemId !== null ? (
            <Link className="srow" to={`/items/${pin.itemId}`}><span className="tcode">{pin.code}</span><span className="sname">{pin.name}</span></Link>
          ) : (
            <span className="meta">아래 화면 댓글에 있습니다.</span>
          )}
          {pin.status && <span className="tstatus">{pin.status}</span>}
          <div className="grow" />
          {mayChange && <button type="button" className="btn ghost sm" onClick={() => pins.pick({ for: 'move', pinId: pin.id })}>옮기기</button>}
          {mayChange && (
            <button type="button" className="btn ghost sm" disabled={busy} onClick={() => void run(async () => {
              await screenPinApi.remove(pin.id)
              pins.setSelected(null)
              await pins.load()
            })}>핀 빼기</button>
          )}
          <button type="button" className="btn ghost sm" aria-label="닫기" onClick={() => pins.setSelected(null)}>닫기</button>
        </>
      )
    }
  }
  if (!body && !pins.error) return null
  return (
    <div className="pinbar" role="region" aria-label="핀">
      {body}
      {pins.error && <ErrorNote>{pins.error}</ErrorNote>}
    </div>
  )
}

/** 화면 댓글: the comment threads pinned on the screen, open ones first; hovering one shows its pin. */
export function PinnedComments({ projectId, data, pins }: { projectId: number; data: OwnerPageData; pins: Pins }) {
  const { user } = useAuth()
  const { users } = useNames(projectId)
  const [threads, setThreads] = useState<ThreadView[]>([])
  const screenId = data.owner.id
  const reload = useCallback(() => commentApi.forItem(screenId).then(setThreads, () => {}), [screenId])
  useEffect(() => {
    void reload()
  }, [reload, pins.pins])

  const pinned = threads.filter((t) => pins.ofThread.has(t.id))
    .sort((a, b) => Number(a.resolvedAt !== null) - Number(b.resolvedAt !== null))
  const mayResolve = !!user && canEdit(user, 'SCREEN', data.owner.bizId, -1)
  return (
    <section className="osec" aria-label="화면 댓글">
      <header className="osechead">
        <h3>화면 댓글 <span className="hcount">{pinned.filter((t) => t.resolvedAt === null).length}</span></h3>
      </header>
      {pinned.length === 0 ? <p className="meta">핀 꽂기로 화면의 한 곳을 찍어 댓글, 요청, 명세를 꽂습니다.</p> : pinned.map((t) => {
        const pin = pins.ofThread.get(t.id) as ScreenPin
        return (
          <div key={t.id} className={`pinthread${pins.hover === pin.id || pins.selected === pin.id ? ' on' : ''}`}
            onMouseEnter={() => pins.setHover(pin.id)} onMouseLeave={() => pins.setHover(null)}>
            <PinDot pins={pins} pin={pin} />
            <ThreadCard thread={t} anchor={`화면 ${pins.numbers.get(pin.id)}번`} meId={user?.id ?? null}
              mayResolve={mayResolve || t.createdBy === user?.id} users={users} onChanged={() => void reload()} />
          </div>
        )
      })}
    </section>
  )
}
