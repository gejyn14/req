import Collaboration from '@tiptap/extension-collaboration'
import CollaborationCaret from '@tiptap/extension-collaboration-caret'
import type { AnyExtension } from '@tiptap/core'
import { EditorContent, useEditor, type Editor } from '@tiptap/react'
import { useEffect, useRef, useState } from 'react'
import type * as Y from 'yjs'
import { filesOf } from '../attachments/files'
import { richExtensions } from '../richtext/extensions'
import { pasteMarkdown } from '../richtext/pasteMarkdown'
import { pictures, putPictures } from '../richtext/pictures'
import { PLACEHOLDER, Toolbar, useMentions } from '../richtext/RichEditor'
import '../richtext/richtext.css'
import type { DocProvider } from './DocProvider'
import { MentionClaims } from './mentionClaims'
import { FIELD } from './readable'

const NONE: AnyExtension[] = []

export interface DocEditorProps {
  doc: Y.Doc
  /** The live document's socket; absent for a version, which only shows. */
  provider?: DocProvider
  editable: boolean
  label: string
  /** Who the caret is shown as on this side; the server names it for everyone else. */
  user?: { name: string; color: string }
  upload?: (file: File) => Promise<number>
  onError?: (text: string) => void
  onEditor?: (editor: Editor | null) => void
  /** The project whose items `#` finds and the chips name; without it, the app's current project. */
  projectId?: number | null
  /** An old version's time (an ISO instant): its chips name items and people as they were then. */
  asOf?: string
  /** More of the page's own (the highlights of comments on the text); the same array for the editor's life. */
  extensions?: AnyExtension[]
}

/**
 * The document in TipTap, bound to the Y.Doc: everyone's changes merge there, and with a provider each person's caret
 * shows with their name. Undo takes back only one's own changes. Pictures pasted, dropped or picked go up as files of
 * the item, as in a rich field; `#` and `@` put chips as in every body (each @chip this writer puts in is claimed, so
 * the server credits its mention to them); IO 항목 넣기 puts the live view of the 화면's IO 항목, which the page around the
 * editor draws (screenIo.tsx). Pasted markdown goes in converted.
 */
export function DocEditor({ doc, provider, editable, label, user, upload, onError, onEditor, projectId, asOf, extensions = NONE }: DocEditorProps) {
  const editorRef = useRef<Editor | null>(null)
  const latest = useRef({ upload, onError })
  latest.current = { upload, onError }
  const [uploading, setUploading] = useState(0)
  const count = useRef(0)
  const counted = (d: number) => {
    count.current += d
    setUploading(count.current)
  }
  const mentions = useMentions(projectId, editable, asOf)

  const add = (files: File[], at: number | null, pasted: boolean) => {
    const up = latest.current.upload
    if (!up) return
    void putPictures(() => editorRef.current, files, at, pasted, up, (t) => latest.current.onError?.(t), counted)
  }

  const editor = useEditor({
    extensions: [
      ...richExtensions({ placeholder: editable ? PLACEHOLDER : undefined, pictureGone: '없는 그림', mentions: mentions.hooks, shared: true,
        document: true }),
      Collaboration.configure({ document: doc, field: FIELD }),
      ...(provider ? [
        CollaborationCaret.configure({ provider, user: user ?? { name: '', color: '#868e96' } }),
        MentionClaims.configure({ claim: (users) => provider.claim(users) }),
      ] : []),
      ...extensions,
    ],
    editable,
    editorProps: {
      attributes: { role: 'textbox', 'aria-multiline': 'true', 'aria-label': label, class: 'rtbody docbody' },
      handlePaste: (view, event) => {
        const files = pictures(filesOf(event.clipboardData))
        if (!files.length || !latest.current.upload) return pasteMarkdown(view, event, () => editorRef.current)
        add(files, null, true)
        return true
      },
      handleDrop: (view, event, _slice, moved) => {
        if (moved || !latest.current.upload) return false
        const files = pictures(filesOf(event.dataTransfer, false))
        if (!files.length) return false
        event.preventDefault()
        add(files, view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos ?? null, false)
        return true
      },
      handleKeyDown: (_view, event) => {
        if (event.key === 'Escape' && mentions.picking()) event.stopPropagation() // the picker closes, and nothing around it
        return false
      },
    },
    onBlur: () => mentions.close(),
  }, [doc, provider])
  editorRef.current = editor

  useEffect(() => {
    onEditor?.(editor)
    return () => onEditor?.(null)
  }, [editor, onEditor])

  useEffect(() => {
    if (!editor.isDestroyed && editor.isEditable !== editable) editor.setEditable(editable)
  }, [editor, editable])

  return (
    <div className={editable ? 'rt doc' : 'rt ro doc'}>
      {editable && <Toolbar editor={editor} uploading={uploading} io onPick={upload ? (files) => add(files, null, false) : undefined} />}
      <EditorContent editor={editor} />
      {mentions.overlay}
    </div>
  )
}
