import { useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent } from 'react'
import { ArrowDown, ArrowUp, IndentDecrease, IndentIncrease, Plus } from 'lucide-react'
import { api } from '../../api/http'
import { useSignedIn } from '../../auth/AuthContext'
import type { BizItem } from '../../biz/BizContext'
import { childrenMap, outlineDepth, outlineSize, parseOutline, SHOWN_LEVELS, type OutlineNode } from '../../biz/tree'
import { canAddBiz, canMoveBiz, canRenameBiz } from '../../permissions'
import '../../biz/biz.css'

/** Where a new 업무 is being typed: under `parentId`, at `index` among its 업무. */
interface Draft {
  parentId: number | null
  index: number
}

interface Row {
  biz: BizItem
  depth: number
  /** Its place among the 업무 beside it. */
  index: number
}

/** The 업무 in tree order, each with its depth and place; an 업무 whose parent is not listed sits at the top. */
function rowsOf(biz: BizItem[]): Row[] {
  const under = childrenMap(biz)
  const out: Row[] = []
  const walk = (parent: number | null, depth: number) => (under.get(parent) ?? []).forEach((b, index) => {
    out.push({ biz: b, depth, index })
    walk(b.id, depth + 1)
  })
  walk(null, 1)
  return out
}

/** A paste of more than one line: an outline to add. */
function pastedOutline(e: ClipboardEvent<HTMLInputElement>): OutlineNode[] | null {
  const text = e.clipboardData.getData('text/plain')
  if (!/\n/.test(text.trim())) return null
  const nodes = parseOutline(text)
  return nodes.length ? nodes : null
}

/**
 * The 업무 as an outline: names typed in place, Enter for the next 업무 below, Tab and Shift+Tab to go under the one above
 * or back out, the arrows to move. Pasting an indented list (tabs or two spaces a level) makes the whole tree there.
 * Codes are made when left blank. Deeper than 3 levels is allowed, with a note.
 */
export function BizOutline({ biz, base, settings, guard, onChanged }: {
  biz: BizItem[]
  base: string
  /** May turn an 업무's 사용 on and off. */
  settings: boolean
  guard: (action: () => Promise<void>) => Promise<void>
  onChanged: () => Promise<void>
}) {
  const user = useSignedIn()
  const rows = useMemo(() => rowsOf(biz), [biz])
  const under = useMemo(() => childrenMap(biz), [biz])
  const [draft, setDraft] = useState<Draft | null>(null)
  const [form, setForm] = useState({ code: '', name: '' })
  const [outline, setOutline] = useState('')
  const busy = useRef(false)
  const byId = useMemo(() => new Map(biz.map((b) => [b.id, b])), [biz])
  const kids = (id: number | null) => under.get(id) ?? []
  const parentOf = (b: BizItem) => (b.parentId != null && byId.has(b.parentId) ? b.parentId : null)

  const run = (action: () => Promise<void>) => {
    if (busy.current) return Promise.resolve()
    busy.current = true
    return guard(async () => {
      await action()
      await onChanged()
    }).finally(() => {
      busy.current = false
    })
  }

  const move = (b: BizItem, parentId: number | null, index: number) => {
    if (!canMoveBiz(user, b.id, parentId)) return
    void run(() => api.post(`${base}/biz/${b.id}/move`, { parentId, index }).then(() => {}))
  }
  const up = (r: Row) => r.index > 0 && move(r.biz, parentOf(r.biz), r.index - 1)
  const down = (r: Row) => r.index < kids(parentOf(r.biz)).length - 1 && move(r.biz, parentOf(r.biz), r.index + 1)
  const indent = (r: Row) => {
    const prev = kids(parentOf(r.biz))[r.index - 1]
    if (prev) move(r.biz, prev.id, kids(prev.id).length)
  }
  const outdent = (r: Row) => {
    const p = parentOf(r.biz)
    if (p === null) return
    const parent = byId.get(p)!
    move(r.biz, parentOf(parent), kids(parentOf(parent)).findIndex((x) => x.id === p) + 1)
  }
  const mayIndent = (r: Row) => {
    const prev = kids(parentOf(r.biz))[r.index - 1]
    return !!prev && canMoveBiz(user, r.biz.id, prev.id)
  }
  const mayOutdent = (r: Row) => {
    const p = parentOf(r.biz)
    return p !== null && canMoveBiz(user, r.biz.id, parentOf(byId.get(p)!))
  }

  /** `at`: where the draft is; none for the end of the top. */
  const addOne = async (name: string, at: Draft | null, code?: string) => {
    let made = false
    await run(async () => {
      await api.post<BizItem>(`${base}/biz`, { ...(code ? { code } : {}), name, ...(at ? { parentId: at.parentId, index: at.index } : {}) })
      made = true
      // The next 업무 goes right below, as in an outline.
      setDraft(at ? { parentId: at.parentId, index: at.index + 1 } : null)
    })
    return made
  }
  const addTree = (nodes: OutlineNode[], at: Draft | null) =>
    run(async () => {
      await api.post(`${base}/biz/tree`, { parentId: at?.parentId ?? null, index: at?.index ?? null, nodes })
      setDraft(null)
      setOutline('')
    })

  const rename = (b: BizItem, change: { name?: string; code?: string }) => {
    if (change.name !== undefined && (!change.name.trim() || change.name === b.name)) return
    if (change.code !== undefined && (!change.code.trim() || change.code === b.code)) return
    void run(() => api.patch(`${base}/biz/${b.id}`, change).then(() => {}))
  }

  const onNameKey = (e: KeyboardEvent<HTMLInputElement>, r: Row) => {
    if (e.nativeEvent.isComposing) return
    if (e.key === 'Enter') {
      e.preventDefault()
      rename(r.biz, { name: e.currentTarget.value })
      if (canAddBiz(user, parentOf(r.biz))) setDraft({ parentId: parentOf(r.biz), index: r.index + 1 })
    } else if (e.key === 'Tab' && !e.altKey && !e.ctrlKey && !e.metaKey) {
      if (e.shiftKey ? !mayOutdent(r) : !mayIndent(r)) return
      e.preventDefault()
      if (e.shiftKey) outdent(r)
      else indent(r)
    }
  }

  const onDraftKey = (e: KeyboardEvent<HTMLInputElement>, at: Draft) => {
    if (e.nativeEvent.isComposing) return
    if (e.key === 'Enter') {
      e.preventDefault()
      const name = e.currentTarget.value.trim()
      if (name) void addOne(name, at)
      else setDraft(null)
    } else if (e.key === 'Escape') {
      e.preventDefault()
      setDraft(null)
    } else if (e.key === 'Tab' && !e.altKey && !e.ctrlKey && !e.metaKey) {
      const siblings = kids(at.parentId)
      if (e.shiftKey) {
        if (at.parentId === null) return
        const parent = byId.get(at.parentId)!
        const to = parentOf(parent)
        if (!canAddBiz(user, to)) return
        e.preventDefault()
        setDraft({ parentId: to, index: kids(to).findIndex((x) => x.id === parent.id) + 1 })
      } else {
        const prev = siblings[at.index - 1]
        if (!prev || !canAddBiz(user, prev.id)) return
        e.preventDefault()
        setDraft({ parentId: prev.id, index: kids(prev.id).length })
      }
    }
  }

  // The draft goes after the 업무 before it and all under that one, or right under its parent when it comes first.
  const draftAfter = (() => {
    if (!draft) return undefined
    const before = kids(draft.parentId)[draft.index - 1]
    if (!before) return draft.parentId
    const at = rows.findIndex((r) => r.biz.id === before.id)
    let last = at
    while (last + 1 < rows.length && rows[last + 1].depth > rows[at].depth) last++
    return rows[last].biz.id
  })()
  const draftDepth = draft ? (draft.parentId === null ? 1 : (rows.find((r) => r.biz.id === draft.parentId)?.depth ?? 0) + 1) : 0
  const draftRow = draft && (
    <tr key="draft" className="ondraft">
      <td className="mono meta">자동</td>
      <td>
        <div style={{ paddingLeft: (draftDepth - 1) * 20 }}>
          <input className="inp" aria-label="새 업무 이름" placeholder="이름, Enter로 추가" autoFocus
            onKeyDown={(e) => onDraftKey(e, draft)}
            onBlur={(e) => !e.currentTarget.value.trim() && setDraft(null)}
            onPaste={(e) => {
              const nodes = pastedOutline(e)
              if (!nodes) return
              e.preventDefault()
              void addTree(nodes, draft)
            }} />
        </div>
      </td>
      <td className="meta">{draftDepth}단계</td>
      <td />
      <td />
    </tr>
  )

  const pasted = outline.trim() ? parseOutline(outline) : []
  return (
    <>
      <form className="inline-form" onSubmit={(e) => {
        e.preventDefault()
        void addOne(form.name.trim(), null, form.code.trim() || undefined).then((made) => made && setForm({ code: '', name: '' }))
      }}>
        <label className="field">
          <span>코드</span>
          <input className="inp" value={form.code} placeholder="비우면 자동" onChange={(e) => setForm({ ...form, code: e.target.value })} />
        </label>
        <label className="field">
          <span>이름</span>
          <input className="inp" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })}
            onPaste={(e) => {
              const nodes = pastedOutline(e)
              if (!nodes) return
              e.preventDefault()
              void addTree(nodes, null)
            }} />
        </label>
        <button className="btn primary" type="submit" disabled={!form.name.trim()}>업무 추가</button>
      </form>
      <details className="bizpaste">
        <summary>여러 줄로 추가</summary>
        <p className="meta">한 줄에 업무 하나. 탭이나 공백 두 칸으로 들여쓰면 윗줄 아래 업무가 됩니다. 코드는 "이름 (코드)"로 적거나 비워 둡니다.</p>
        <textarea className="inp" aria-label="여러 줄로 추가" rows={6} value={outline} spellCheck={false}
          placeholder={'증거금\n  통합증거금\n    증거금 산출\n자금'} onChange={(e) => setOutline(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Tab' || e.altKey || e.ctrlKey || e.metaKey) return
            // Tab indents the line here, as in an outline, instead of leaving the box.
            e.preventDefault()
            const t = e.currentTarget
            const start = t.value.lastIndexOf('\n', t.selectionStart - 1) + 1
            const next = e.shiftKey
              ? t.value.slice(0, start) + t.value.slice(start).replace(/^(\t| {1,2})/, '')
              : t.value.slice(0, start) + '\t' + t.value.slice(start)
            setOutline(next)
          }} />
        <div className="tablebar">
          <button type="button" className="btn" disabled={pasted.length === 0} onClick={() => void addTree(pasted, null)}>
            {pasted.length ? `업무 ${outlineSize(pasted)}개 추가` : '목록 추가'}
          </button>
          {outlineDepth(pasted) > SHOWN_LEVELS && <span className="meta warntext">{SHOWN_LEVELS}단계보다 깊습니다.</span>}
        </div>
      </details>
      <table className="tbl bizoutline" aria-label="업무">
        <thead><tr><th>코드</th><th>이름</th><th>단계</th><th>사용</th><th>옮기기</th></tr></thead>
        <tbody>
          {draft && draftAfter === null && draftRow}
          {rows.map((r) => {
            const b = r.biz
            const renamable = canRenameBiz(user, b.id)
            return [
              <tr key={b.id} className={b.active ? undefined : 'off'}>
                <td className="mono">
                  {renamable ? (
                    <input className="inp sm bizcode" aria-label={`${b.code} 코드`} defaultValue={b.code} key={b.code}
                      onBlur={(e) => rename(b, { code: e.target.value.trim() })} />
                  ) : b.code}
                </td>
                <td>
                  <div className="bizname" style={{ paddingLeft: (r.depth - 1) * 20 }}>
                    {renamable ? (
                      <input className="inp" aria-label={`${b.code} 이름`} defaultValue={b.name} key={b.name}
                        onBlur={(e) => rename(b, { name: e.target.value })} onKeyDown={(e) => onNameKey(e, r)}
                        onPaste={(e) => {
                          const nodes = pastedOutline(e)
                          if (!nodes || !canAddBiz(user, parentOf(b))) return
                          e.preventDefault()
                          void addTree(nodes, { parentId: parentOf(b), index: r.index + 1 })
                        }} />
                    ) : b.name}
                  </div>
                </td>
                <td className="meta">
                  {r.depth}단계{r.depth > SHOWN_LEVELS && <span className="warntext" title={`${SHOWN_LEVELS}단계보다 깊으면 찾기 어렵습니다.`}> · 깊음</span>}
                </td>
                <td>
                  <input type="checkbox" aria-label={`${b.code} 사용`} checked={b.active} disabled={!settings}
                    title={settings ? undefined : '업무 사용 여부는 관리자가 정합니다.'}
                    onChange={(e) => void run(() => api.patch(`${base}/biz/${b.id}`, { active: e.target.checked }).then(() => {}))} />
                </td>
                <td className="bizmoves">
                  <button type="button" className="btn ghost sm iconbtn" aria-label={`${b.name} 위로`} title="위로"
                    disabled={r.index === 0 || !canMoveBiz(user, b.id, parentOf(b))} onClick={() => up(r)}><ArrowUp /></button>
                  <button type="button" className="btn ghost sm iconbtn" aria-label={`${b.name} 아래로`} title="아래로"
                    disabled={r.index >= kids(parentOf(b)).length - 1 || !canMoveBiz(user, b.id, parentOf(b))} onClick={() => down(r)}><ArrowDown /></button>
                  <button type="button" className="btn ghost sm iconbtn" aria-label={`${b.name} 내어쓰기`} title="내어쓰기 (Shift+Tab)"
                    disabled={!mayOutdent(r)} onClick={() => outdent(r)}><IndentDecrease /></button>
                  <button type="button" className="btn ghost sm iconbtn" aria-label={`${b.name} 들여쓰기`} title="들여쓰기 (Tab)"
                    disabled={!mayIndent(r)} onClick={() => indent(r)}><IndentIncrease /></button>
                  {canAddBiz(user, b.id) && (
                    <button type="button" className="btn ghost sm iconbtn" aria-label={`${b.name} 아래에 업무 추가`} title="아래에 업무 추가"
                      onClick={() => setDraft({ parentId: b.id, index: kids(b.id).length })}><Plus /></button>
                  )}
                </td>
              </tr>,
              draft && draftAfter === b.id ? draftRow : null,
            ]
          })}
        </tbody>
      </table>
    </>
  )
}
