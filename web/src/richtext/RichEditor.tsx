import { EditorContent, useEditor, useEditorState, type Editor } from '@tiptap/react'
import { useEffect, useRef, useState } from 'react'
import { ApiError } from '../api/http'
import { filesOf } from '../attachments/files'
import { screenshotName } from '../grid/pasteImage'
import { richExtensions } from './extensions'
import './richtext.css'
import { allowedHref, attachmentSrc, EMPTY_DOC, sameDoc, type RichNode } from './value'

export interface RichEditorProps {
  /** The body shown (null: none). A new one shows unless the user has changes not yet committed, or `hold`. */
  doc: RichNode | null
  label: string
  editable: boolean
  /** Keep what the user wrote even when `doc` changes (the server refused it: they fix it rather than lose it). */
  hold?: boolean
  /** Puts an image among the item's files and resolves to its attachment id; without it no picture can be added. */
  upload?: (file: File) => Promise<number>
  /** A changed body is done: focus left the editor, or Mod+Enter. Not used with `onSubmit`. */
  onCommit?: (doc: RichNode) => void
  /** In a dialog: Mod+Enter submits what is there, and leaving the editor commits nothing. */
  onSubmit?: (doc: RichNode) => void
  /** Each change the user makes. */
  onChange?: (doc: RichNode) => void
  /** How many pictures are still on their way up. */
  onUploading?: (count: number) => void
  /** Why a picture could not be added. */
  onError?: (text: string) => void
  autoFocus?: boolean
  /** What a picture whose file cannot be shown reads as instead of a broken image (a copy kept after its files went). */
  pictureGone?: string
}

/** The server serves these as pictures (never SVG, which it serves as a download). */
const PICTURE = /^image\/(png|jpeg|gif|webp|bmp)$/
const PICTURE_TYPES = 'image/png,image/jpeg,image/gif,image/webp,image/bmp'
const PLACEHOLDER = '내용을 입력하세요. # 제목, - 목록, 1. 번호 목록; 그림은 붙여넣거나 끌어다 놓으세요.'

const pictures = (files: File[]) => files.filter((f) => PICTURE.test(f.type))

/**
 * A rich text body (req.template.RichText): TipTap with the extensions the server allows, Markdown shortcuts from the
 * starter kit, and a toolbar. Pictures pasted, dropped or picked go up as files of the item first and into the body as
 * `attachment:<id>`. Read-only, it is the same body rendered, with no toolbar.
 */
export function RichEditor(p: RichEditorProps) {
  const latest = useRef(p)
  latest.current = p
  const dirty = useRef(false)
  const editorRef = useRef<Editor | null>(null)
  const uploads = useRef(0)
  const [uploading, setUploading] = useState(0)

  const commit = () => {
    const ed = editorRef.current
    if (!ed || ed.isDestroyed || !dirty.current) return
    dirty.current = false
    const doc = ed.getJSON() as RichNode
    if (!sameDoc(doc, latest.current.doc)) latest.current.onCommit?.(doc)
  }

  const counted = (d: number) => {
    uploads.current += d
    setUploading(uploads.current)
    latest.current.onUploading?.(uploads.current)
  }

  /** Uploads the pictures in order and puts each where it was dropped (null: at the cursor), one after another. */
  const add = async (files: File[], at: number | null, pasted: boolean) => {
    const upload = latest.current.upload
    if (!upload) {
      latest.current.onError?.('저장된 항목에만 그림을 넣을 수 있습니다.')
      return
    }
    counted(files.length)
    let pos = at
    for (const f of files) {
      const file = pasted ? new File([f], screenshotName(new Date(), f.type), { type: f.type }) : f
      try {
        const id = await upload(file)
        const ed = editorRef.current
        if (!ed || ed.isDestroyed) continue
        const image = { type: 'image', attrs: { src: attachmentSrc(id), alt: file.name } }
        if (pos === null) ed.commands.insertContent(image)
        else ed.commands.insertContentAt(Math.min(pos, ed.state.doc.content.size), image)
        pos = null
      } catch (e) {
        latest.current.onError?.(e instanceof ApiError ? e.message : `그림을 올리지 못했습니다: ${file.name}`)
      } finally {
        counted(-1)
      }
    }
    if (!latest.current.onSubmit && !editorRef.current?.isFocused) commit() // the user left before the picture arrived
  }

  const editor = useEditor({
    extensions: richExtensions(p.editable ? PLACEHOLDER : undefined, p.pictureGone),
    content: p.doc ?? EMPTY_DOC,
    editable: p.editable,
    autofocus: p.autoFocus ? 'end' : false,
    editorProps: {
      attributes: { role: 'textbox', 'aria-multiline': 'true', 'aria-label': p.label, class: 'rtbody' },
      handlePaste: (_view, event) => {
        const files = pictures(filesOf(event.clipboardData))
        if (!files.length) return false
        void add(files, null, true)
        return true
      },
      handleDrop: (view, event, _slice, moved) => {
        if (moved) return false
        const files = pictures(filesOf(event.dataTransfer, false))
        if (!files.length) return false
        event.preventDefault()
        void add(files, view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos ?? null, false)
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
        if (event.key === 'Escape' && !latest.current.onSubmit && dirty.current) { // a second Esc goes on to the panel
          event.stopPropagation()
          dirty.current = false
          ed.commands.setContent(latest.current.doc ?? EMPTY_DOC, { emitUpdate: false })
          return true
        }
        return false
      },
    },
    onUpdate: ({ editor: ed }) => {
      dirty.current = true
      latest.current.onChange?.(ed.getJSON() as RichNode)
    },
    onBlur: () => {
      if (!latest.current.onSubmit) commit()
    },
  }, [])
  editorRef.current = editor

  useEffect(() => {
    if (!editor.isDestroyed && editor.isEditable !== p.editable) editor.setEditable(p.editable)
  }, [editor, p.editable])

  useEffect(() => () => commit(), []) // leaving the item or closing the panel keeps what was written

  useEffect(() => {
    if (editor.isDestroyed || dirty.current || p.hold) return
    if (!sameDoc(editor.getJSON() as RichNode, p.doc)) editor.commands.setContent(p.doc ?? EMPTY_DOC, { emitUpdate: false })
  }, [editor, p.doc, p.hold])

  return (
    <div className={p.editable ? 'rt' : 'rt ro'}>
      {p.editable && <Toolbar editor={editor} uploading={uploading} onPick={p.upload ? (files) => void add(files, null, false) : undefined} />}
      <EditorContent editor={editor} />
    </div>
  )
}

interface ToolbarProps {
  editor: Editor
  uploading: number
  /** Pictures chosen with 그림 넣기; absent: no picture can be added here. */
  onPick?: (files: File[]) => void
}

/** Buttons keep the cursor in the body (they never take focus by mouse), so a click does not count as leaving it. */
function Toolbar({ editor, uploading, onPick }: ToolbarProps) {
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
      {button('굵게', 'B', s.bold, () => chain().toggleBold().run(), '굵게 (Ctrl+B)')}
      {button('기울임', 'I', s.italic, () => chain().toggleItalic().run(), '기울임 (Ctrl+I)')}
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
