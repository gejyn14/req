import { afterEach, describe, expect, it, vi } from 'vitest'
import { api, ApiError } from '../api/http'
import { resetMetaCache } from '../meta'
import { attachmentApi, fileSize, fileUrl, limitText } from './api'

describe('attachmentApi', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    resetMetaCache()
  })

  it('a file over /api/meta\'s maxAttachmentSize is refused with the server\'s 413, never sent', async () => {
    vi.spyOn(api, 'get').mockResolvedValue({ maxAttachmentSize: 1024 })
    const upload = vi.spyOn(api, 'upload').mockResolvedValue({ id: 1 })
    const err = await attachmentApi.toItem(5, new File([new Uint8Array(1025)], 'big.bin')).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect((err as ApiError).status).toBe(413)
    expect((err as ApiError).code).toBe('FILE_TOO_LARGE')
    expect((err as ApiError).message).toBe('파일이 너무 큽니다. 1KB까지 올릴 수 있습니다.')
    expect(upload).not.toHaveBeenCalled()
    const ok = new File([new Uint8Array(1024)], 'ok.bin')
    await attachmentApi.toItem(5, ok)
    await attachmentApi.toComment(40, ok)
    expect(upload.mock.calls).toEqual([['/api/items/5/attachments', ok], ['/api/comments/40/attachments', ok]])
  })

  it('without the limit (meta not loaded) the file goes, and the server decides', async () => {
    vi.spyOn(api, 'get').mockRejectedValue(new ApiError(0, 'NETWORK', 'x'))
    const upload = vi.spyOn(api, 'upload').mockResolvedValue({ id: 1 })
    await attachmentApi.toItem(5, new File(['x'], 'a.txt'))
    expect(upload).toHaveBeenCalledTimes(1)
  })

  it('lists, removes and restores at the item\'s and the attachment\'s paths', async () => {
    const get = vi.spyOn(api, 'get').mockResolvedValue([])
    const del = vi.spyOn(api, 'del').mockResolvedValue({})
    const post = vi.spyOn(api, 'post').mockResolvedValue({})
    await attachmentApi.forItem(5)
    await attachmentApi.forItem(5, true)
    await attachmentApi.remove(7)
    await attachmentApi.restore(7)
    expect(get.mock.calls).toEqual([['/api/items/5/attachments'], ['/api/items/5/attachments?removed=true']])
    expect(del).toHaveBeenCalledWith('/api/attachments/7')
    expect(post).toHaveBeenCalledWith('/api/attachments/7/restore')
    expect(fileUrl(7)).toBe('/api/attachments/7')
  })

  it('sizes read as people say them; the limit as the server words it', () => {
    expect(fileSize(300)).toBe('300 B')
    expect(fileSize(1536)).toBe('1.5 KB')
    expect(fileSize(2 * 1024 * 1024)).toBe('2.0 MB')
    expect(fileSize(150 * 1024 * 1024)).toBe('150 MB')
    expect(fileSize(3 * 1024 ** 3)).toBe('3.0 GB')
    expect(limitText(200 * 1024 * 1024)).toBe('200MB')
    expect(limitText(1024)).toBe('1KB')
    expect(limitText(1536)).toBe('1536B')
  })
})
