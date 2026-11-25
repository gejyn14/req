import { Component, lazy, type ReactNode } from 'react'
import { platform } from './platform'

/** A page's code did not load: an old tab after a redeploy asks for chunk files the server no longer has. */
export class ChunkLoadError extends Error {
  constructor(cause: unknown) {
    super('A page of the app could not be loaded', { cause })
    this.name = 'ChunkLoadError'
  }
}

/**
 * What import() rejects with when the page's file could not be fetched: Chromium (Edge, Chrome), Firefox, Safari, and
 * Vite's preload of the page's stylesheet. A page whose code was fetched but threw as it ran is a bug, not a new version.
 */
const FETCH_FAILED = /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Unable to preload CSS/

/** lazy() for every page loaded on demand: an import whose file could not be fetched becomes a ChunkLoadError for StaleChunkBoundary. */
export const lazyChunk: typeof lazy = (load) =>
  lazy(() =>
    load().catch((e: unknown) => {
      throw e instanceof Error && FETCH_FAILED.test(e.message) ? new ChunkLoadError(e) : e
    }),
  )

type State = { caught: false } | { caught: true; error: unknown }

/** Around lazily loaded pages: when their code is gone, offer the new version instead of a blank page. Other errors go on up. */
export class StaleChunkBoundary extends Component<{ children: ReactNode }, State> {
  state: State = { caught: false }

  static getDerivedStateFromError(error: unknown): State {
    return { caught: true, error }
  }

  render() {
    if (!this.state.caught) return this.props.children
    if (!(this.state.error instanceof ChunkLoadError)) throw this.state.error
    return (
      <div className="reloadbar" role="status">
        새 버전이 있습니다 ·{' '}
        <button type="button" className="btn ghost sm" onClick={() => platform.reload()}>
          새로고침
        </button>
      </div>
    )
  }
}
