import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { Component, Suspense, type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { platform } from './platform'
import { lazyChunk, StaleChunkBoundary } from './staleChunk'

/** Stands in for whatever is above the boundary: records what reaches it. */
class Outer extends Component<{ children: ReactNode; onError: (e: unknown) => void }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  componentDidCatch(error: unknown) {
    this.props.onError(error)
  }
  render() {
    return this.state.failed ? <p>outer</p> : this.props.children
  }
}

describe('StaleChunkBoundary', () => {
  beforeEach(() => vi.spyOn(console, 'error').mockImplementation(() => {})) // React reports every caught error
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('a lazy page whose code is gone (an old tab after a redeploy) offers 새로고침, which reloads', async () => {
    const reload = vi.spyOn(platform, 'reload').mockImplementation(() => {})
    const Page = lazyChunk(() => Promise.reject(new TypeError('Failed to fetch dynamically imported module: /assets/ImportPage-old.js')))
    render(<StaleChunkBoundary><Suspense fallback={null}><Page /></Suspense></StaleChunkBoundary>)
    expect((await screen.findByRole('status')).textContent).toBe('새 버전이 있습니다 · 새로고침')
    fireEvent.click(screen.getByRole('button', { name: '새로고침' }))
    expect(reload).toHaveBeenCalledOnce()
  })

  it.each([
    ['Chrome and Edge', new TypeError('Failed to fetch dynamically imported module: http://req.example/assets/ImportPage-old.js')],
    ['Firefox', new TypeError('error loading dynamically imported module: http://req.example/assets/ImportPage-old.js')],
    ['Safari', new TypeError('Importing a module script failed.')],
    ['Vite, for the page\'s stylesheet', new Error('Unable to preload CSS for http://req.example/assets/ImportPage-old.css')],
  ])('%s: the page\'s file could not be fetched, so 새로고침 is offered', async (_, failure) => {
    const Page = lazyChunk(() => Promise.reject(failure))
    render(<StaleChunkBoundary><Suspense fallback={null}><Page /></Suspense></StaleChunkBoundary>)
    expect((await screen.findByRole('status')).textContent).toBe('새 버전이 있습니다 · 새로고침')
  })

  it('a page whose code was fetched but failed while it ran is not taken for a new version: it goes on up', async () => {
    const seen: unknown[] = []
    const bug = new ReferenceError('settings is not defined')
    const Page = lazyChunk(() => Promise.reject(bug)) // what import() rejects with when the module throws as it is evaluated
    render(<Outer onError={(e) => seen.push(e)}><StaleChunkBoundary><Suspense fallback={null}><Page /></Suspense></StaleChunkBoundary></Outer>)
    expect(await screen.findByText('outer')).toBeTruthy()
    expect(seen).toEqual([bug])
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('a lazy page that loads shows as usual', async () => {
    const Page = lazyChunk(() => Promise.resolve({ default: () => <p>가져오기</p> }))
    render(<StaleChunkBoundary><Suspense fallback={null}><Page /></Suspense></StaleChunkBoundary>)
    expect(await screen.findByText('가져오기')).toBeTruthy()
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('an error in a page that did load is not taken for a new version: it goes on up', async () => {
    const seen: unknown[] = []
    const bug = new Error('a bug in the page')
    const Broken = lazyChunk(() => Promise.resolve({ default: (): ReactNode => { throw bug } }))
    render(<Outer onError={(e) => seen.push(e)}><StaleChunkBoundary><Suspense fallback={null}><Broken /></Suspense></StaleChunkBoundary></Outer>)
    expect(await screen.findByText('outer')).toBeTruthy()
    expect(seen).toEqual([bug])
    expect(screen.queryByRole('status')).toBeNull()
  })
})
