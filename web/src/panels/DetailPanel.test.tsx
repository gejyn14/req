import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '../api/http'
import type { ItemDto, SessionUser } from '../api/types'
import { attachmentApi } from '../attachments/api'
import type { AttachmentView } from '../attachments/types'
import { AuthProvider } from '../auth/AuthContext'
import { BizProvider } from '../biz/BizContext'
import { resetLookups } from '../lookups'
import { resetMetaCache } from '../meta'
import type { ListSnapshot, ListStore } from '../sync/ListStore'
import { DetailPanel, type DetailTab } from './DetailPanel'
import { TEST_META } from './testing'

const ITEM: ItemDto = {
  id: 5, type: 'SCREEN', code: 'SCR-5', name: '주문 화면', bizId: 3, systemId: null, origin: 'CURRENT', ownerId: null, status: '작성중',
  parentId: null, sortKey: 'a', fields: {}, version: 1, createdBy: 1, updatedBy: 1, updatedAt: '2026-11-24T00:00:00Z',
}
const ME: SessionUser = { id: 8, login: 'ba1', displayName: '김민준', role: 'BA', roleLabel: 'BA', bizIds: [3], mustChangePassword: false }

/** What DetailPanel reads of its store: one loaded item, no links, no counts. */
function fakeStore(): ListStore {
  const snap = {
    byId: new Map([[5, ITEM]]), links: [], templateVersion: 1, loaded: true, error: null, pending: new Map(), rejected: new Map(),
    commentCounts: new Map(), attachmentCounts: new Map(),
  } as unknown as ListSnapshot
  return {
    type: 'SCREEN', subscribe: () => () => {}, getSnapshot: () => snap, applyBatch: () => 'op',
    watchComments: () => () => {}, watchAttachments: () => () => {},
  } as unknown as ListStore
}

function setup(tab: DetailTab, mode: 'drawer' | 'page' = 'drawer') {
  vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
    if (path === '/api/auth/me') return structuredClone(ME)
    throw new Error(`not needed here: ${path}`)
  })
  vi.spyOn(attachmentApi, 'forItem').mockResolvedValue([])
  const upload = vi.spyOn(attachmentApi, 'toItem').mockResolvedValue({ id: 1 } as AttachmentView)
  render(
    <MemoryRouter>
      <AuthProvider>
        <BizProvider>
          <DetailPanel store={fakeStore()} itemId={5} meta={TEST_META} projectId={1} mode={mode} tab={tab} onTab={() => {}} onOpen={() => {}}
            onClose={() => {}} />
        </BizProvider>
      </AuthProvider>
    </MemoryRouter>,
  )
  return { upload, panel: screen.getByLabelText('항목 상세') }
}

const shot = () => new File([new Uint8Array(4)], 'image.png', { type: 'image/png' })
const clip = (file: File, text = '') => ({
  clipboardData: { getData: (t: string) => (t === 'text/plain' ? text : ''), files: [file], items: [{ kind: 'file', type: file.type, getAsFile: () => file }] },
})

describe('DetailPanel', () => {
  beforeEach(() => {
    resetLookups()
    resetMetaCache()
  })
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('on 첨부, a paste right after the tab was clicked (the tab button has the focus) attaches the clipboard\'s files', async () => {
    const { upload, panel } = setup('attachments')
    await screen.findByText(/파일을 끌어다 놓거나 붙여넣기/) // signed in: the tab takes files
    const tab = within(panel).getByRole('tab', { name: '첨부' })
    const file = shot()
    await act(async () => fireEvent.paste(tab, clip(file)))
    expect(upload).toHaveBeenCalledWith(5, file)
    // Anywhere else in the panel too (its header, the panel itself, which takes the focus a click leaves on it).
    expect(panel.tabIndex).toBe(-1)
    await act(async () => fireEvent.paste(panel, clip(shot())))
    await act(async () => fireEvent.paste(within(panel).getByRole('heading'), clip(shot())))
    expect(upload).toHaveBeenCalledTimes(3)
    // Text on the clipboard is a paste of text: nothing attached.
    await act(async () => fireEvent.paste(tab, clip(shot(), '글')))
    expect(upload).toHaveBeenCalledTimes(3)
  })

  it('the same on the item page', async () => {
    const { upload, panel } = setup('attachments', 'page')
    await screen.findByText(/파일을 끌어다 놓거나 붙여넣기/)
    await act(async () => fireEvent.paste(within(panel).getByRole('tab', { name: '첨부' }), clip(shot())))
    expect(upload).toHaveBeenCalledTimes(1)
  })

  it('on another tab a paste attaches nothing', async () => {
    const { upload, panel } = setup('links')
    await waitFor(() => expect(within(panel).getByRole('tab', { name: '연결' }).getAttribute('aria-selected')).toBe('true'))
    await act(async () => fireEvent.paste(within(panel).getByRole('tab', { name: '첨부' }), clip(shot())))
    expect(upload).not.toHaveBeenCalled()
  })
})
