import { Suspense } from 'react'
import { lazyChunk, StaleChunkBoundary } from '../staleChunk'
import type { RichEditorProps } from './RichEditor'
import { blankDoc } from './value'

const RichEditor = lazyChunk(() => import('./RichEditor').then((m) => ({ default: m.RichEditor })))

/**
 * A rich text body in the editor, whose code loads on first use; until it has, the body's text. Read-only and empty, it
 * says so, rather than show a reader a blank box.
 */
export function RichBody({ text, ...props }: RichEditorProps & { text: string }) {
  if (!props.editable && blankDoc(props.doc)) return <p className="meta">내용 없음</p>
  return (
    <StaleChunkBoundary>
      <Suspense fallback={<div className="rtwait" aria-busy="true">{text}</div>}>
        <RichEditor {...props} />
      </Suspense>
    </StaleChunkBoundary>
  )
}
