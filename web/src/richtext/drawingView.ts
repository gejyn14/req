import { createContext, type ReactNode } from 'react'
import type * as Y from 'yjs'

/**
 * How the page around a 화면설계서 draws its drawing block (screenDrawing.tsx), given the Y.Doc the editor is bound to:
 * the live document's, or a version's. Apart from the node, so a page provides it without loading the editor.
 */
export type DrawingViewRenderer = (doc: Y.Doc | null) => ReactNode

export const DrawingViewContext = createContext<DrawingViewRenderer | null>(null)
