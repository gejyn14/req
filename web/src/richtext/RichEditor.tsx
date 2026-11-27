import { EditorContent, useEditor, useEditorState, type Editor } from '@tiptap/react'
import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { useInRouterContext, useNavigate } from 'react-router'
import { filesOf } from '../attachments/files'
import { useProjectId } from '../biz/BizContext'
import { askLabels, noteLabel, searchUsers, type UserRef } from '../lookups'
import { loadMeta, type Meta } from '../meta'
import { keyLabel, keymap } from '../keymap'
import { platform } from '../platform'
import { searchProject, type ItemHit } from '../search/api'
import { hitCode } from '../search/hits'
import { richExtensions } from './extensions'
import type { MentionHooks, PickerState } from './mention'
import { pasteMarkdown } from './pasteMarkdown'
import { PICTURE_TYPES, pictures, putPictures } from './pictures'
import './richtext.css'
import { allowedHref, EMPTY_DOC, IDLE_COMMIT_MS, itemMentionIds, sameDoc, type RichNode } from './value'

export interface RichEditorProps {
  /** The body shown (null: none). A new one shows unless the user has changes not yet committed, or `hold`. */
  doc: RichNode | null
  label: string
  editable: boolean
  /** Keep what the user wrote even when `doc` changes (the server refused it: they fix it rather than lose it). */
  hold?: boolean
  /** Puts an image among the item's files and resolves to its attachment id; without it no picture can be added. */
  upload?: (file: File) => Promise<number>
  /**
   * A changed body is done: typing stopped for a second, focus left the editor, Mod+Enter, or the page is being hidden or
   * closed. Not used with `onSubmit`.
   */
  onCommit?: (doc: RichNode) => void
  /** The body holds typing not yet handed to `onCommit` (true), or no longer (false). */
  onDirty?: (dirty: boolean) => void
  /** In a dialog: Mod+Enter submits what is there, and leaving the editor commits nothing. */
  onSubmit?: (doc: RichNode) => void
  /** Each change the user makes. */
  onChange?: (doc: RichNode) => void
  /** How many pictures are still on their way up. */
  onUploading?: (count: number) => void
  /** Why a picture could not be added. */
  onError?: (text: string) => void
  /** Files pasted or dropped on the body that are not pictures: the caller attaches them. Without it, the user is told where they go. */
  onFiles?: (files: File[]) => void
  autoFocus?: boolean
  /**
   * Text typed before the body had the focus (a grid cell's first keys): read once it has, and put at its end. Every
   * editor made for this body reads it, so one made again while the body first loads still gets it.
   */
  typed?: () => string
  /** What a picture whose file cannot be shown reads as instead of a broken image (a copy kept after its files went). */
  pictureGone?: string
  /** The project whose items `#` finds and the chips name; without it, the app's current project. */
  projectId?: number | null
  /** The readable copy of a co-edited document (개발 명세): it may hold the IO view. */
  document?: boolean
  /** A value as it was at this ISO instant (이 시점 보기): its chips name items and people as they were then. */
  asOf?: string
  /** What the body says while empty and writable; PLACEHOLDER without it. */
  placeholder?: string
}

/** What an empty body that can be written in says. */
export const PLACEHOLDER = `내용을 적으세요. 화면을 캡처해 ${keyLabel(keymap.paste as string)}로 붙여 넣을 수 있습니다.`
/** The `#` picker shows this many items. */
const PICK_LIMIT = 8
/** The open picker as shown: its hits stay while the next ones load, `hi` is the one Enter picks. */
interface Shown {
  state: PickerState
  hits: PickerState['hits']
  hi: number
}

/** One editor's `#` and `@`: what its extensions take, and what is drawn beside its body. */
export interface Mentions {
  hooks: MentionHooks
  /** The open picker, and the router's navigate for a chip's click. */
  overlay: ReactNode
  /** A picker is open: its Esc closes it and nothing around the body. */
  picking: () => boolean
  close: () => void
}

/**
 * The `#` item and `@` person pickers of one editor over `projectId` (null: the app's current project), and its chips'
 * clicks: in a body being written (`editable`) the item opens in another window, so what is written stays as it is.
 */
export function useMentions(projectId: number | null | undefined, editable: boolean, asOf?: string): Mentions {
  const appProject = useProjectId()
  const project = useRef<number | null>(null)
  project.current = projectId ?? appProject
  const then = useRef<string | null>(null)
  then.current = asOf ?? null
  const writing = useRef(editable)
  writing.current = editable
  const navigate = useRef<((path: string) => void) | null>(null)
  const shownRef = useRef<Shown | null>(null)
  const [shown, setShownState] = useState<Shown | null>(null)
  const setShown = (s: Shown | null) => {
    shownRef.current = s
    setShownState(s)
  }

  const [hooks] = useState<MentionHooks>(() => ({
    projectId: () => project.current,
    open: (id) => {
      const path = `/items/${id}`
      if (writing.current || !navigate.current) platform.openWindow(path)
      else navigate.current(path)
    },
    picker: (state) => {
      const prev = shownRef.current
      if (!state) return setShown(null)
      const same = prev?.state.kind === state.kind
      const hits = state.loading && same && state.hits.length === 0 ? prev.hits : state.hits
      setShown({ state, hits, hi: same && prev.state.query === state.query ? Math.min(prev.hi, Math.max(0, hits.length - 1)) : 0 })
    },
    key: (event) => {
      const s = shownRef.current
      if (!s || event.isComposing || event.keyCode === 229) return false
      if (event.key === 'Escape') return true // the picker closes; what was typed stays
      const plain = !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey
      if (!plain) return false
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        if (s.hits.length) setShown({ ...s, hi: (s.hi + (event.key === 'ArrowDown' ? 1 : s.hits.length - 1)) % s.hits.length })
        return true
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        const hit = s.hits[s.hi]
        if (hit) s.state.choose(hit)
        return !!hit || s.state.loading
      }
      return false
    },
    items: (q) => {
      const pid = project.current
      return pid === null ? Promise.resolve([]) : searchProject(pid, q, { comments: false, limit: PICK_LIMIT }).then((r) => r.items)
    },
    users: (q) => searchUsers(q),
    picked: (hit) => {
      if (project.current !== null) noteLabel(project.current, hit.item)
    },
    asOf: () => then.current,
  }))

  const overlay = (
    <>
      {useInRouterContext() && <RouterDoor to={navigate} />}
      {shown && <MentionPicker shown={shown} onHover={(hi) => setShown({ ...shown, hi })} />}
    </>
  )
  return { hooks, overlay, picking: () => shownRef.current !== null, close: () => setShown(null) }
}

/**
 * A rich text body (req.template.RichText): TipTap with the extensions the server allows, Markdown shortcuts from the
 * starter kit, pasted markdown converted, and a toolbar. Pictures pasted, dropped or picked go up as files of the item first and into the body as
 * `attachment:<id>`. `#` and `@` open a picker of items or people, whose pick becomes a chip; chips show the item's
 * live code, name and status. Read-only, it is the same body rendered, with no toolbar.
 */
export function RichEditor(p: RichEditorProps) {
  const latest = useRef(p)
  latest.current = p
  const dirty = useRef(false)
  const idle = useRef<ReturnType<typeof setTimeout> | null>(null)
  const setDirty = (d: boolean) => {
    if (idle.current) clearTimeout(idle.current)
    idle.current = null
    if (dirty.current !== d) latest.current.onDirty?.(d)
    dirty.current = d
  }
  const editorRef = useRef<Editor | null>(null)
  const uploads = useRef(0)
  const [uploading, setUploading] = useState(0)
  const appProject = useProjectId()
  const projectId = p.projectId ?? appProject
  const mentions = useMentions(projectId, p.editable, p.asOf)

  const commit = () => {
    const ed = editorRef.current
    if (!ed || ed.isDestroyed || !dirty.current) return
    setDirty(false)
    const doc = ed.getJSON() as RichNode
    if (!sameDoc(doc, latest.current.doc)) latest.current.onCommit?.(doc)
  }

  const counted = (d: number) => {
    uploads.current += d
    setUploading(uploads.current)
    latest.current.onUploading?.(uploads.current)
  }

  /** Uploads the pictures in order and puts each where it was dropped (null: at the cursor), one after another. */
  /** The files of a paste or a drop that are not pictures go to the caller, or the user is told where they go. */
  const others = (all: File[], pics: File[]) => {
    const rest = all.filter((f) => !pics.includes(f))
    if (!rest.length) return
    if (latest.current.onFiles) latest.current.onFiles(rest)
    else latest.current.onError?.('본문에는 그림만 넣습니다. 다른 파일은 첨부 탭에 넣으세요.')
  }
  const add = async (files: File[], at: number | null, pasted: boolean) => {
    const upload = latest.current.upload
    if (!upload) {
      latest.current.onError?.('저장된 항목에만 그림을 넣을 수 있습니다.')
      return
    }
    await putPictures(() => editorRef.current, files, at, pasted, upload, (t) => latest.current.onError?.(t), counted)
    if (!latest.current.onSubmit && !editorRef.current?.isFocused) commit() // the user left before the picture arrived
  }

  const editor = useEditor({
    extensions: richExtensions({ placeholder: p.editable ? p.placeholder ?? PLACEHOLDER : undefined, pictureGone: p.pictureGone, mentions: mentions.hooks,
      document: p.document }),
    content: p.doc ?? EMPTY_DOC,
    editable: p.editable,
    autofocus: p.autoFocus ? 'end' : false,
    editorProps: {
      attributes: { role: 'textbox', 'aria-multiline': 'true', 'aria-label': p.label, class: 'rtbody' },
      handlePaste: (view, event) => {
        const all = filesOf(event.clipboardData)
        const files = pictures(all)
        others(all, files)
        if (!files.length) return all.length > 0 || pasteMarkdown(view, event, () => editorRef.current)
        void add(files, null, true)
        return true
      },
      handleDrop: (view, event, _slice, moved) => {
        if (moved) return false
        const all = filesOf(event.dataTransfer, false)
        if (!all.length) return false
        event.preventDefault()
        const files = pictures(all)
        others(all, files)
        if (files.length) void add(files, view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos ?? null, false)
        return true
      },
      handleKeyDown: (_view, event) => {
        if (event.isComposing || event.keyCode === 229) return false // the IME owns this key
        const ed = editorRef.current
        if (!ed) return false
        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
          const submit = latest.current.onSubmit
          if (submit) submit(ed.getJSON() as RichNode)
          else commit()
          return true
        }
        if (event.key === 'Escape' && mentions.picking()) { // the picker's: it closes, and nothing around the body does
          event.stopPropagation()
          return false
        }
        if (event.key === 'Escape' && !latest.current.onSubmit && dirty.current) { // a second Esc goes on to the panel
          event.stopPropagation()
          setDirty(false)
          ed.commands.setContent(latest.current.doc ?? EMPTY_DOC, { emitUpdate: false })
          return true
        }
        return false
      },
    },
    onCreate: ({ editor: ed }) => {
      const read = latest.current.typed
      if (!read) return
      // after the focus has moved here, so an IME composition the old place held is finished and in its text
      setTimeout(() => {
        if (ed.isDestroyed) return
        ed.commands.focus('end')
        setTimeout(() => {
          const text = read()
          if (text && !ed.isDestroyed) ed.chain().focus('end').insertContent(text).run()
        }, 0)
      }, 0)
    },
    onUpdate: ({ editor: ed }) => {
      setDirty(true)
      if (latest.current.onCommit && !latest.current.onSubmit) idle.current = setTimeout(commit, IDLE_COMMIT_MS)
      latest.current.onChange?.(ed.getJSON() as RichNode)
    },
    onBlur: () => {
      mentions.close()
      if (!latest.current.onSubmit) commit()
    },
  }, [])
  editorRef.current = editor

  // one request for every chip of the body, and of every other body drawn with it
  useEffect(() => {
    if (projectId !== null) askLabels(projectId, itemMentionIds(p.doc))
  }, [projectId, p.doc])

  useEffect(() => {
    if (!editor.isDestroyed && editor.isEditable !== p.editable) editor.setEditable(p.editable)
  }, [editor, p.editable])

  useEffect(() => () => commit(), []) // leaving the item or closing the panel keeps what was written

  // A closed or reloaded tab never unmounts: what was typed goes out as the page is hidden, and leaving asks first.
  const saves = !!p.onCommit && !p.onSubmit
  useEffect(() => {
    if (!saves) return
    const away = () => commit()
    const hidden = () => document.visibilityState === 'hidden' && commit()
    const offLeave = platform.onBeforeUnload(() => {
      if (!dirty.current) return false
      commit()
      return true
    })
    window.addEventListener('pagehide', away)
    document.addEventListener('visibilitychange', hidden)
    return () => {
      offLeave()
      window.removeEventListener('pagehide', away)
      document.removeEventListener('visibilitychange', hidden)
    }
  }, [saves])

  useEffect(() => {
    if (editor.isDestroyed || dirty.current || p.hold) return
    if (!sameDoc(editor.getJSON() as RichNode, p.doc)) editor.commands.setContent(p.doc ?? EMPTY_DOC, { emitUpdate: false })
  }, [editor, p.doc, p.hold])

  return (
    <div className={p.editable ? 'rt' : 'rt ro'}>
      {p.editable && <Toolbar editor={editor} uploading={uploading} onPick={p.upload ? (files) => void add(files, null, false) : undefined} />}
      <EditorContent editor={editor} />
      {mentions.overlay}
    </div>
  )
}

/** Hands the router's navigate to code outside React (a chip's click). */
function RouterDoor({ to }: { to: RefObject<((path: string) => void) | null> }) {
  const go = useNavigate()
  useEffect(() => {
    to.current = (path) => void go(path)
    return () => {
      to.current = null
    }
  }, [go, to])
  return null
}

/** The `#` or `@` picker, under what is being typed. Its rows never take the focus, so the body keeps the caret. */
function MentionPicker({ shown, onHover }: { shown: Shown; onHover: (i: number) => void }) {
  const { state: s, hits, hi } = shown
  const [meta, setMeta] = useState<Meta | null>(null)
  useEffect(() => {
    if (s.kind === 'item') loadMeta().then(setMeta, () => {})
  }, [s.kind])
  const typeLabel = (type: string) => meta?.itemTypes.find((t) => t.code === type)?.label ?? type
  const item = s.kind === 'item'
  const empty = !s.query.trim()
    ? (item ? '코드나 이름을 입력하세요.' : '이름을 입력하세요.')
    : hits.length === 0 ? (s.loading ? '찾는 중…' : item ? '일치하는 항목이 없습니다.' : '일치하는 사람이 없습니다.') : null
  const style = s.rect && (s.rect.width || s.rect.height || s.rect.top) ? { top: s.rect.bottom + 4, left: s.rect.left } : undefined
  return (
    <ul className={style ? 'mentionpick rtpick' : 'mentionpick'} role="listbox" aria-label={item ? '항목 선택' : '사용자 선택'} style={style}
      onMouseDown={(e) => e.preventDefault()}>
      {empty !== null ? <li className="empty">{empty}</li> : hits.map((h, i) => (
        <li key={'item' in h ? h.item.id : h.id} role="option" aria-selected={i === hi} className={i === hi ? 'hi' : undefined}
          onMouseEnter={() => onHover(i)} onMouseDown={(e) => {
            e.preventDefault()
            s.choose(h)
          }}>
          {'item' in h ? <ItemRow hit={h} type={typeLabel(h.item.type)} /> : <UserRow user={h} />}
        </li>
      ))}
    </ul>
  )
}

function ItemRow({ hit, type }: { hit: ItemHit; type: string }) {
  return (
    <>
      <span className="tcode">{hitCode(hit)}</span> {hit.item.name} <span className="pill">{type}</span>
      {hit.item.status && <> <span className="tstatus">{hit.item.status}</span></>}
    </>
  )
}

function UserRow({ user }: { user: UserRef }) {
  return <><span className="who">{user.displayName}</span> <span className="meta">{user.department} · {user.login}</span></>
}

export interface ToolbarProps {
  editor: Editor
  uploading: number
  /** Pictures chosen with 그림 넣기; absent: no picture can be added here. */
  onPick?: (files: File[]) => void
  /** A 화면's document: IO 항목 넣기 puts the live view of its IO 항목 at the cursor, 화면 그림 넣기 its drawing. */
  io?: boolean
}

/** Buttons keep the cursor in the body (they never take focus by mouse), so a click does not count as leaving it. */
export function Toolbar({ editor, uploading, onPick, io }: ToolbarProps) {
  const s = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      h1: e.isActive('heading', { level: 1 }), h2: e.isActive('heading', { level: 2 }), h3: e.isActive('heading', { level: 3 }),
      bold: e.isActive('bold'), italic: e.isActive('italic'), bullet: e.isActive('bulletList'), ordered: e.isActive('orderedList'),
      link: e.isActive('link'), table: e.isActive('table'),
    }),
  })
  const [href, setHref] = useState<string | null>(null)
  const [linkError, setLinkError] = useState<string | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const chain = () => editor.chain().focus()

  const button = (label: string, text: string, on: boolean | null, run: () => void, title = label) => (
    <button type="button" className={on ? 'rtb on' : 'rtb'} aria-label={label} title={title} aria-pressed={on ?? undefined}
      onMouseDown={(e) => e.preventDefault()} onClick={run}>{text}</button>
  )

  const openLink = () => {
    setLinkError(null)
    setHref(s.link ? String(editor.getAttributes('link').href ?? '') : '')
  }
  const applyLink = () => {
    const v = (href ?? '').trim()
    if (v === '') {
      chain().extendMarkRange('link').unsetLink().run()
    } else if (!allowedHref(v)) {
      setLinkError('http, https, mailto 주소나 /로 시작하는 이 앱의 경로만 링크할 수 있습니다.')
      return
    } else if (editor.state.selection.empty && !s.link) {
      chain().insertContent({ type: 'text', text: v, marks: [{ type: 'link', attrs: { href: v } }] }).run()
    } else {
      chain().extendMarkRange('link').setLink({ href: v }).run()
    }
    setHref(null)
  }

  return (
    <div className="rttools" role="toolbar" aria-label="서식">
      {button('제목 1', 'H1', s.h1, () => chain().toggleHeading({ level: 1 }).run(), '제목 1 (# 띄어쓰기)')}
      {button('제목 2', 'H2', s.h2, () => chain().toggleHeading({ level: 2 }).run(), '제목 2 (## 띄어쓰기)')}
      {button('제목 3', 'H3', s.h3, () => chain().toggleHeading({ level: 3 }).run(), '제목 3 (### 띄어쓰기)')}
      <span className="rtsep" />
      {button('굵게', 'B', s.bold, () => chain().toggleBold().run(), `굵게 (${keyLabel('Mod+B')})`)}
      {button('기울임', 'I', s.italic, () => chain().toggleItalic().run(), `기울임 (${keyLabel('Mod+I')})`)}
      <span className="rtsep" />
      {button('글머리 목록', '• 목록', s.bullet, () => chain().toggleBulletList().run(), '글머리 목록 (- 띄어쓰기)')}
      {button('번호 목록', '1. 목록', s.ordered, () => chain().toggleOrderedList().run(), '번호 목록 (1. 띄어쓰기)')}
      <span className="rtsep" />
      {button('표 넣기', '표', null, () => chain().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run())}
      {s.table && (
        <>
          {button('행 추가', '+행', null, () => chain().addRowAfter().run())}
          {button('열 추가', '+열', null, () => chain().addColumnAfter().run())}
          {button('행 삭제', '−행', null, () => chain().deleteRow().run())}
          {button('열 삭제', '−열', null, () => chain().deleteColumn().run())}
          {button('표 삭제', '표 삭제', null, () => chain().deleteTable().run())}
        </>
      )}
      {button('링크', '링크', s.link, openLink)}
      {io && button('IO 항목 넣기', 'IO 항목', null, () => {
        const sel = editor.state.selection
        // a selected picture or IO view (as one just put in is) stays: the view goes after it
        const at = 'node' in sel ? sel.to : { from: sel.from, to: sel.to }
        chain().insertContentAt(at, { type: 'screenIo', attrs: { screen: null } }).run()
      }, '이 화면의 IO 항목을 표로 넣기 (목록이 바뀌면 함께 바뀜)')}
      {io && button('화면 그림 넣기', '화면 그림', null, () => {
        const sel = editor.state.selection
        const at = 'node' in sel ? sel.to : { from: sel.from, to: sel.to }
        chain().insertContentAt(at, { type: 'screenDrawing' }).run()
      }, '이 화면의 그림을 넣기 (그림 탭에서 고치면 함께 바뀜)')}
      {onPick && (
        <>
          {button('그림 넣기', '그림', null, () => fileRef.current?.click())}
          <input ref={fileRef} type="file" accept={PICTURE_TYPES} multiple hidden onChange={(e) => {
            const files = pictures(Array.from(e.target.files ?? []))
            e.target.value = ''
            if (files.length) onPick(files)
          }} />
        </>
      )}
      {uploading > 0 && <span className="meta" role="status">그림 올리는 중… {uploading}</span>}
      {href !== null && (
        <span className="rtlink">
          <input className="inp" aria-label="링크 주소" placeholder="https 주소나 /items/… 경로" value={href} autoFocus
            aria-invalid={linkError ? true : undefined}
            onChange={(e) => setHref(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return
              if (e.key === 'Enter') {
                e.preventDefault()
                applyLink()
              } else if (e.key === 'Escape') {
                e.preventDefault()
                e.stopPropagation()
                setHref(null)
                editor.commands.focus()
              }
            }} />
          <button type="button" className="btn sm" onClick={applyLink}>적용</button>
          {linkError && <span className="ierr" role="alert">{linkError}</span>}
        </span>
      )}
    </div>
  )
}
