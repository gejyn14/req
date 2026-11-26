import { mergeAttributes, Node } from '@tiptap/core'
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from '@tiptap/react'
import { useContext } from 'react'
import { IoViewContext } from './ioView'

const screenOf = (v: unknown): number | null => (typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : null)

function IoNodeView({ node, selected }: NodeViewProps) {
  const render = useContext(IoViewContext)
  return (
    <NodeViewWrapper className={selected ? 'rtio on' : 'rtio'} data-type="screenIo">
      {render ? render(screenOf(node.attrs.screen)) : <p className="meta">화면 IO 항목</p>}
    </NodeViewWrapper>
  )
}

/**
 * A document's live view of a 화면's IO 항목 (req.template.RichText's `screenIo`): a block that names the 화면 and holds no
 * rows, so the document never keeps a copy that goes stale. Documents only: a rich field's editor does not know it.
 */
export const ScreenIo = Node.create({
  name: 'screenIo',
  group: 'block',
  atom: true,
  selectable: true,
  draggable: true,
  addAttributes() {
    return {
      screen: {
        default: null,
        parseHTML: (el: HTMLElement) => screenOf(Number(el.getAttribute('data-screen'))),
        renderHTML: (a: { screen?: unknown }) => (screenOf(a.screen) === null ? {} : { 'data-screen': String(a.screen) }),
      },
    }
  },
  parseHTML() {
    return [{ tag: 'div[data-type="screenIo"]' }]
  },
  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-type': 'screenIo' })]
  },
  addNodeView() {
    return ReactNodeViewRenderer(IoNodeView)
  },
})
