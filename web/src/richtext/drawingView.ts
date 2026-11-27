import { createContext, type ReactNode } from 'react'
import type * as Y from 'yjs'

/**
 * How the page around a 화면설계서 draws its drawing block (screenDrawing.tsx), given the Y.Doc the editor is bound to:
 * the live document's, a version's, or null for a readable copy (the 개발 명세 draws the drawing the copy came with).
 * Apart from the node, so a page provides it without loading the editor.
 */
export type DrawingViewRenderer = (doc: Y.Doc | null) => ReactNode

export const DrawingViewContext = createContext<DrawingViewRenderer | null>(null)
