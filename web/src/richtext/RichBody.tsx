import { Suspense } from 'react'
import { lazyChunk, StaleChunkBoundary } from '../staleChunk'
import type { RichEditorProps } from './RichEditor'

const RichEditor = lazyChunk(() => import('./RichEditor').then((m) => ({ default: m.RichEditor })))

/** A rich text body in the editor, whose code loads on first use; until it has, the body's text. */
export function RichBody({ text, ...props }: RichEditorProps & { text: string }) {
  return (
    <StaleChunkBoundary>
      <Suspense fallback={<div className="rtwait" aria-busy="true">{text}</div>}>
        <RichEditor {...props} />
      </Suspense>
    </StaleChunkBoundary>
  )
}
