import { mergeAttributes, Node } from '@tiptap/core'
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from '@tiptap/react'
import { useContext } from 'react'
import type * as Y from 'yjs'
import { DrawingViewContext } from './drawingView'

function DrawingNodeView({ editor, selected }: NodeViewProps) {
  const render = useContext(DrawingViewContext)
  const doc = (editor.extensionManager.extensions.find((e) => e.name === 'collaboration')?.options as { document?: Y.Doc } | undefined)?.document
  return (
    <NodeViewWrapper className={selected ? 'rtio rtdraw on' : 'rtio rtdraw'} data-type="screenDrawing">
      {render ? render(doc ?? null) : <p className="meta">화면 그림은 화면의 그림 탭에서 봅니다.</p>}
    </NodeViewWrapper>
  )
}

/**
 * A 화면설계서's view of the 화면's drawing (req.template.RichText's `screenDrawing`): a block that names nothing. The
 * drawing lives in the same Y.Doc as the text, so the block draws whatever that doc holds and the text never keeps a copy.
 */
export const ScreenDrawing = Node.create({
  name: 'screenDrawing',
  group: 'block',
  atom: true,
  selectable: true,
  draggable: true,
  parseHTML() {
    return [{ tag: 'div[data-type="screenDrawing"]' }]
  },
  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-type': 'screenDrawing' })]
  },
  addNodeView() {
    return ReactNodeViewRenderer(DrawingNodeView)
  },
})
