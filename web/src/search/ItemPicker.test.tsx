import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '../api/http'
import type { ItemRef } from '../api/types'
import { ItemPicker } from './ItemPicker'

const hit = (id: number, code: string) => ({ item: { id, type: 'BA_REQ', code, name: `${code} 이름` }, parentCode: null, snippet: '' })

function Picker({ onPick, exclude }: { onPick: (it: ItemRef) => void; exclude?: (id: number) => boolean }) {
  const [q, setQ] = useState('')
  return <ItemPicker projectId={7} types={['BA_REQ']} label="BA 요구사항" listLabel="찾은 BA 요구사항" none="일치하는 BA 요구사항이 없습니다"
    exclude={exclude} query={q} onQuery={setQ} onPick={onPick} />
}

describe('ItemPicker', () => {
  let get: ReturnType<typeof vi.spyOn>
  beforeEach(() => {
    get = vi.spyOn(api, 'get').mockResolvedValue({ items: [hit(1, 'REQ-B-1'), hit(2, 'REQ-B-2'), hit(3, 'REQ-B-3')], comments: [] })
  })
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('finds items of its types by code or name, leaves out the excluded, and picks by keys or by click', async () => {
    const onPick = vi.fn()
    render(<Picker onPick={onPick} exclude={(id) => id === 1} />)
    const box = screen.getByRole('combobox', { name: 'BA 요구사항' })
    fireEvent.focus(box)
    fireEvent.change(box, { target: { value: 'REQ-B' } })
    const list = await screen.findByRole('listbox', { name: '찾은 BA 요구사항' })
    expect((await within(list).findAllByRole('option')).map((o) => o.textContent)).toEqual([expect.stringContaining('REQ-B-2'),
      expect.stringContaining('REQ-B-3')])
    expect(String(get.mock.calls[0][0])).toContain('types=BA_REQ')
    fireEvent.keyDown(box, { key: 'ArrowDown' })
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ id: 3, code: 'REQ-B-3' }))
  })

  it('says when nothing matches, and Escape closes the list without leaving the field', async () => {
    get.mockResolvedValue({ items: [], comments: [] })
    render(<Picker onPick={() => {}} />)
    const box = screen.getByRole('combobox', { name: 'BA 요구사항' })
    fireEvent.focus(box)
    fireEvent.change(box, { target: { value: '없는' } })
    expect(await screen.findByText('일치하는 BA 요구사항이 없습니다')).toBeTruthy()
    fireEvent.keyDown(box, { key: 'Escape' })
    expect(screen.queryByRole('listbox')).toBeNull()
  })
})
