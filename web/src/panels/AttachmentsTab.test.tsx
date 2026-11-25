import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, ApiError } from '../api/http'
import type { ItemDto, Role, SessionUser } from '../api/types'
import { attachmentApi } from '../attachments/api'
import type { AttachmentView } from '../attachments/types'
import { resetLookups } from '../lookups'
import { resetMetaCache } from '../meta'
import { platform } from '../platform'
import { AttachmentsTab } from './AttachmentsTab'

/** A 현업 요구사항 in 업무 3 that biz1 (8) wrote. */
const ITEM: ItemDto = {
  id: 5, type: 'BIZ_REQ', code: 'REQ-H-5', name: '증거금 요구', bizId: 3, systemId: null, origin: 'CURRENT', ownerId: null, status: '작성중',
  parentId: null, sortKey: 'a', fields: {}, version: 1, createdBy: 8, updatedBy: 8, updatedAt: '2026-11-24T00:00:00Z',
}
const USERS = [
  { id: 3, login: 'ba1', displayName: '김민준', department: '증거금운영팀', active: true },
  { id: 8, login: 'biz1', displayName: '최현업', department: '증거금부', active: true },
]
const user = (id: number, role: Role): SessionUser =>
  ({ id, login: 'u', displayName: '사용자', role, roleLabel: role, bizIds: [3], mustChangePassword: false })
const ME = user(8, 'BUSINESS')

function file(id: number, fileName: string, contentType: string, over: Partial<AttachmentView> = {}): AttachmentView {
  return {
    id, itemId: 5, commentId: null, fileName, contentType, size: 1536, uploadedBy: 3, uploadedAt: '2026-11-24T01:05:00Z', removedAt: null,
    removedBy: null, ...over,
  }
}

const LIVE = [
  file(3, '화면 설명서.pdf', 'application/pdf', { size: 2 * 1024 * 1024 }),
  file(2, '스크린샷.png', 'image/png', { uploadedBy: 8 }),
  file(1, '정의서.xlsx', 'application/octet-stream', { size: 300 }),
]
const REMOVED = [file(9, '옛 파일.docx', 'application/octet-stream', { removedAt: '2026-11-24T02:00:00Z', removedBy: 8 })]

/** ListStore.watchAttachments over a fake socket: `fire(id)` is an attachments message for that item. */
function watcher() {
  const cbs = new Set<(id: number) => void>()
  return {
    watch: (cb: (id: number) => void) => {
      cbs.add(cb)
      return () => void cbs.delete(cb)
    },
    fire: (id: number) => cbs.forEach((cb) => cb(id)),
  }
}

function setup(opts: { me?: SessionUser | null; max?: number } = {}) {
  const lists = { live: structuredClone(LIVE), removed: structuredClone(REMOVED) }
  vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
    if (path === '/api/users') return structuredClone(USERS)
    if (path === '/api/meta') return { maxAttachmentSize: opts.max ?? 200 * 1024 * 1024 }
    throw new Error(`unexpected GET ${path}`)
  })
  const forItem = vi.spyOn(attachmentApi, 'forItem').mockImplementation(async (_id: number, removed = false) =>
    structuredClone(removed ? lists.removed : lists.live))
  const w = watcher()
  render(<AttachmentsTab item={ITEM} projectId={1} watch={w.watch} me={opts.me === undefined ? ME : opts.me} />)
  const tab = screen.getByRole('region', { name: '첨부 파일' })
  return { lists, forItem, fire: w.fire, tab }
}

const png = (name = 'a.png', size = 4) => new File([new Uint8Array(size)], name, { type: 'image/png' })

describe('AttachmentsTab', () => {
  beforeEach(() => {
    resetLookups()
    resetMetaCache()
  })
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('lists each file with its name, size, uploader and time; images as lazy thumbnails in a fixed box', async () => {
    setup()
    const list = await screen.findByRole('list', { name: '첨부 파일 목록' })
    const rows = within(list).getAllByRole('listitem')
    expect(rows.map((r) => within(r).getByRole('button', { name: /열기$/ }).textContent)).toEqual(['화면 설명서.pdf', '스크린샷.png', '정의서.xlsx'])
    await waitFor(() => expect(rows[0].textContent).toContain('김민준'))
    expect(rows[0].textContent).toContain('2.0 MB')
    expect(rows[0].textContent).toContain('2026-11-24 10:05')
    expect(rows[2].textContent).toContain('300 B')
    const thumbs = list.querySelectorAll('img')
    expect(thumbs).toHaveLength(1)
    expect(thumbs[0].getAttribute('src')).toBe('/api/attachments/2')
    expect(thumbs[0].getAttribute('loading')).toBe('lazy')
    expect(thumbs[0].closest('.attthumb')).not.toBeNull()
  })

  it('an image opens full size in the viewer (Esc closes it); a PDF in a window; anything else downloads', async () => {
    const open = vi.spyOn(platform, 'openWindow').mockImplementation(() => {})
    const download = vi.spyOn(platform, 'download').mockImplementation(() => {})
    setup()
    await screen.findByRole('list', { name: '첨부 파일 목록' })
    fireEvent.click(screen.getByRole('button', { name: '스크린샷.png 열기' }))
    const viewer = screen.getByRole('dialog', { name: '스크린샷.png' })
    expect(within(viewer).getByRole('img').getAttribute('src')).toBe('/api/attachments/2')
    fireEvent.keyDown(viewer, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '화면 설명서.pdf 열기' }))
    expect(open).toHaveBeenCalledWith('/api/attachments/3')
    fireEvent.click(screen.getByRole('button', { name: '정의서.xlsx 열기' }))
    expect(download).toHaveBeenCalledWith('/api/attachments/1', '정의서.xlsx')
    expect(open).toHaveBeenCalledTimes(1)
  })

  it('dropped files each go up on their own, 업로드 중… until saved; the list loads again', async () => {
    const { forItem, tab } = setup()
    await screen.findByRole('list', { name: '첨부 파일 목록' })
    const answers: ((v: AttachmentView) => void)[] = []
    const upload = vi.spyOn(attachmentApi, 'toItem').mockImplementation(() => new Promise((resolve) => answers.push(resolve)))
    const zone = within(tab).getByText(/파일을 끌어다 놓거나 붙여넣기/).closest('.dropzone') as HTMLElement
    const files = [png('하나.png'), new File(['x'], '둘.txt', { type: 'text/plain' })]
    await act(async () => {
      fireEvent.drop(zone, { dataTransfer: { files, items: files.map((f) => ({ kind: 'file', type: f.type, getAsFile: () => f })), types: ['Files'] } })
    })
    expect(upload.mock.calls.map(([id, f]) => [id, f.name])).toEqual([[5, '하나.png'], [5, '둘.txt']])
    const pending = within(tab).getByRole('list', { name: '올리는 파일' })
    expect(within(pending).getAllByText('업로드 중…')).toHaveLength(2)
    const loads = forItem.mock.calls.length
    await act(async () => answers[0](file(10, '하나.png', 'image/png')))
    expect(within(pending).getAllByText('업로드 중…')).toHaveLength(1)
    await act(async () => answers[1](file(11, '둘.txt', 'application/octet-stream')))
    expect(within(tab).queryByRole('list', { name: '올리는 파일' })).toBeNull()
    expect(forItem.mock.calls.length).toBeGreaterThan(loads)
  })

  it('the whole tab is the drop target: a drop on its margin attaches; the zone lights up while a file is dragged over it', async () => {
    const { tab } = setup()
    await screen.findByRole('list', { name: '첨부 파일 목록' })
    const upload = vi.spyOn(attachmentApi, 'toItem').mockResolvedValue(file(13, '여백.pdf', 'application/pdf'))
    const zone = tab.querySelector('.dropzone') as HTMLElement
    const margin = within(tab).getByText('삭제된 파일') // the 삭제된 파일 label, well outside the zone
    const pdf = new File(['%PDF'], '여백.pdf', { type: 'application/pdf' })
    const drag = () => ({ dataTransfer: { types: ['Files'], files: [pdf], items: [{ kind: 'file', type: pdf.type, getAsFile: () => pdf }], dropEffect: 'none' } })
    const over = drag()
    expect(fireEvent.dragOver(margin, over)).toBe(false) // taken: no browser default
    expect(over.dataTransfer.dropEffect).toBe('copy')
    expect(zone.classList.contains('over')).toBe(true)
    fireEvent.dragLeave(tab, { relatedTarget: document.body })
    expect(zone.classList.contains('over')).toBe(false)
    fireEvent.dragOver(margin, drag())
    await act(async () => {
      expect(fireEvent.drop(margin, drag())).toBe(false)
    })
    expect(upload).toHaveBeenCalledWith(5, pdf)
    expect(zone.classList.contains('over')).toBe(false)
  })

  it('a paste anywhere in the tab attaches the clipboard\'s files; a failed one says why and offers 다시 시도', async () => {
    const { tab } = setup()
    await screen.findByRole('list', { name: '첨부 파일 목록' })
    const upload = vi.spyOn(attachmentApi, 'toItem')
      .mockRejectedValueOnce(new ApiError(0, 'NETWORK', '서버에 연결할 수 없습니다.'))
      .mockResolvedValueOnce(file(12, 'a.png', 'image/png'))
    const shot = png()
    await act(async () => {
      fireEvent.paste(within(tab).getByRole('list', { name: '첨부 파일 목록' }), {
        clipboardData: { getData: () => '', files: [shot], items: [{ kind: 'file', type: 'image/png', getAsFile: () => shot }] },
      })
    })
    const pending = within(tab).getByRole('list', { name: '올리는 파일' })
    expect(pending.textContent).toContain('서버에 연결할 수 없습니다.')
    await act(async () => fireEvent.click(within(pending).getByRole('button', { name: '다시 시도' })))
    expect(upload).toHaveBeenCalledTimes(2)
    expect(upload.mock.calls[1][1]).toBe(shot)
    expect(within(tab).queryByRole('list', { name: '올리는 파일' })).toBeNull()
  })

  it('a file over the limit is refused before it is sent, with the limit', async () => {
    const { tab } = setup({ max: 1024 })
    await screen.findByRole('list', { name: '첨부 파일 목록' })
    const upload = vi.spyOn(api, 'upload')
    const input = within(tab).getByLabelText('파일 선택', { selector: 'input' }) as HTMLInputElement
    await waitFor(async () => {
      await act(async () => fireEvent.change(input, { target: { files: [png('big.png', 2048)] } }))
      expect(within(tab).getByRole('list', { name: '올리는 파일' }).textContent).toContain('파일이 너무 큽니다 (최대 1KB).')
    })
    expect(upload).not.toHaveBeenCalled()
    expect(within(tab).queryByRole('button', { name: '다시 시도' })).toBeNull()
  })

  it('삭제 removes a file; 삭제된 파일 lists the removed ones with 복원, still openable', async () => {
    const { lists, tab } = setup()
    await screen.findByRole('list', { name: '첨부 파일 목록' })
    const remove = vi.spyOn(attachmentApi, 'remove').mockImplementation(async (id: number) => {
      const gone = lists.live.find((a) => a.id === id)!
      lists.live = lists.live.filter((a) => a.id !== id)
      return { ...gone, removedAt: '2026-11-25T00:00:00Z', removedBy: 8 }
    })
    const row = screen.getByRole('button', { name: '정의서.xlsx 열기' }).closest('li') as HTMLElement
    await act(async () => fireEvent.click(within(row).getByRole('button', { name: '삭제' })))
    expect(remove).toHaveBeenCalledWith(1)
    await waitFor(() => expect(screen.queryByRole('button', { name: '정의서.xlsx 열기' })).toBeNull())

    const restore = vi.spyOn(attachmentApi, 'restore').mockResolvedValue(REMOVED[0])
    await act(async () => fireEvent.click(within(tab).getByRole('checkbox', { name: '삭제된 파일' })))
    const removed = await within(tab).findByRole('list', { name: '삭제된 파일 목록' })
    const old = within(removed).getByRole('listitem')
    expect(old.textContent).toContain('옛 파일.docx')
    expect(within(old).getByRole('button', { name: '옛 파일.docx 열기' })).toBeTruthy()
    await act(async () => fireEvent.click(within(old).getByRole('button', { name: '복원' })))
    expect(restore).toHaveBeenCalledWith(9)
  })

  it('loads again on each attachments message for the item (anyone\'s change)', async () => {
    const { forItem, fire } = setup()
    await screen.findByRole('list', { name: '첨부 파일 목록' })
    const n = forItem.mock.calls.length
    await act(async () => fire(6))
    expect(forItem.mock.calls.length).toBe(n)
    await act(async () => fire(5))
    expect(forItem.mock.calls.length).toBe(n + 1)
  })

  it('a viewer sees the files but neither the drop zone nor 삭제', async () => {
    const { tab } = setup({ me: user(20, 'VIEWER') })
    await screen.findByRole('list', { name: '첨부 파일 목록' })
    expect(within(tab).queryByText(/파일을 끌어다 놓거나/)).toBeNull()
    expect(within(tab).queryByRole('button', { name: '삭제' })).toBeNull()
  })

  it('a BA adds no file to a 현업 요구사항 someone else wrote, and removes and restores only the files they put there', async () => {
    const upload = vi.spyOn(attachmentApi, 'toItem')
    const { tab } = setup({ me: user(3, 'BA') })
    const list = await screen.findByRole('list', { name: '첨부 파일 목록' })
    expect(within(tab).queryByText(/파일을 끌어다 놓거나/)).toBeNull()
    const withRemove = within(list).getAllByRole('listitem').filter((r) => within(r).queryByRole('button', { name: '삭제' }))
    expect(withRemove.map((r) => within(r).getByRole('button', { name: /열기$/ }).textContent)).toEqual(['화면 설명서.pdf', '정의서.xlsx'])
    const shot = png()
    await act(async () => {
      fireEvent.paste(list, { clipboardData: { getData: () => '', files: [shot], items: [{ kind: 'file', type: 'image/png', getAsFile: () => shot }] } })
    })
    expect(upload).not.toHaveBeenCalled()
    expect(within(tab).queryByRole('list', { name: '올리는 파일' })).toBeNull()

    await act(async () => fireEvent.click(within(tab).getByRole('checkbox', { name: '삭제된 파일' })))
    const removed = await within(tab).findByRole('list', { name: '삭제된 파일 목록' })
    expect(within(removed).getByRole('button', { name: '복원' })).toBeTruthy() // 옛 파일.docx: the BA put it there
  })

  it('a DEV assigned to the 업무 adds files to a 화면 and removes any of them', async () => {
    vi.spyOn(attachmentApi, 'forItem').mockResolvedValue(structuredClone(LIVE))
    vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
      if (path === '/api/users') return structuredClone(USERS)
      return { maxAttachmentSize: 200 * 1024 * 1024 }
    })
    render(<AttachmentsTab item={{ ...ITEM, type: 'SCREEN', createdBy: 3 }} projectId={1} watch={() => () => {}} me={user(4, 'DEV')} />)
    const list = await screen.findByRole('list', { name: '첨부 파일 목록' })
    expect(screen.getByText(/파일을 끌어다 놓거나/)).toBeTruthy()
    expect(within(list).getAllByRole('button', { name: '삭제' })).toHaveLength(3)
  })
})
