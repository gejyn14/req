import { fireEvent } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { installDropGuard } from './dropGuard'

describe('installDropGuard', () => {
  let remove: () => void = () => {}
  afterEach(() => {
    remove()
    document.body.innerHTML = ''
  })

  const files = () => ({ types: ['Files'], files: [new File(['%PDF'], '설명서.pdf')], dropEffect: 'copy' })

  it('a file dragged or dropped where nothing takes it is refused, so the browser never opens it and leaves the app', () => {
    remove = installDropGuard(window)
    const over = files()
    expect(fireEvent.dragOver(document.body, { dataTransfer: over })).toBe(false) // cancelled
    expect(over.dropEffect).toBe('none') // the no-drop cursor
    expect(fireEvent.drop(document.body, { dataTransfer: files() })).toBe(false)
  })

  it('a drop target that takes the drag keeps it: its own dropEffect stays', () => {
    remove = installDropGuard(window)
    const zone = document.createElement('div')
    document.body.appendChild(zone)
    zone.addEventListener('dragover', (e) => {
      e.preventDefault()
      ;(e as DragEvent).dataTransfer!.dropEffect = 'copy'
    })
    const over = files()
    fireEvent.dragOver(zone, { dataTransfer: over })
    expect(over.dropEffect).toBe('copy')
  })

  it('text drags are left alone (a selection dragged into a text box)', () => {
    remove = installDropGuard(window)
    const text = { types: ['text/plain'], files: [], dropEffect: 'copy' }
    expect(fireEvent.dragOver(document.body, { dataTransfer: text })).toBe(true)
    expect(fireEvent.drop(document.body, { dataTransfer: text })).toBe(true)
    expect(text.dropEffect).toBe('copy')
  })

  it('removing it lets the page have drops again', () => {
    installDropGuard(window)()
    expect(fireEvent.drop(document.body, { dataTransfer: files() })).toBe(true)
  })
})
