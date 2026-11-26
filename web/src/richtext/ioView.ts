import { createContext, type ReactNode } from 'react'

/**
 * How the page around a document draws its IO views (screenIo.tsx): the rows of a 화면's IO 항목, `screen` being that
 * 화면's id (null: the document's own). The 문서 tab draws them live; 개발 명세 as the page read them. Apart from the node,
 * so a page provides it without loading the editor.
 */
export type IoViewRenderer = (screen: number | null) => ReactNode

export const IoViewContext = createContext<IoViewRenderer | null>(null)
