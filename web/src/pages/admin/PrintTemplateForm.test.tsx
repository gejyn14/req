import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api, ApiError } from '../../api/http'
import type { PrintTemplate } from '../../docview/api'
import { PrintTemplateForm } from './PrintTemplateForm'

const SAVED: PrintTemplate = { titleFormat: '{프로젝트} {목록} 정의서', company: '', header: '', footer: '', logo: null, updatedAt: null }

describe('PrintTemplateForm', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('saves a field as it is left, shows the title as it will print, and takes a picture as the logo at once', async () => {
    vi.spyOn(api, 'get').mockResolvedValue(SAVED)
    const put = vi.spyOn(api, 'put').mockImplementation(async (_path, body) => ({ ...SAVED, ...(body as object), logo: null, updatedAt: '2026-11-29T01:00:00Z' }))
    const withLogo = { ...SAVED, logo: { id: 9, fileName: 'logo.png' }, updatedAt: '2026-11-29T01:01:00Z' }
    const upload = vi.spyOn(api, 'upload').mockResolvedValue(withLogo)
    render(<PrintTemplateForm projectId={3} projectName="신원장" />)

    const title = await screen.findByRole('textbox', { name: '문서 제목 형식' })
    expect(screen.getByText(/^예: 신원장 화면 정의서 · /)).toBeTruthy()
    fireEvent.change(title, { target: { value: '{목록} 정의서 ({기준선})' } })
    expect(screen.getByText(/^예: 화면 정의서 · /)).toBeTruthy()
    fireEvent.blur(title)
    await waitFor(() => expect(put).toHaveBeenCalledWith('/api/admin/projects/3/print-template', {
      titleFormat: '{목록} 정의서 ({기준선})', company: '', header: '', footer: '', logoId: null,
    }))
    expect(await screen.findByText(/^저장됨 · /)).toBeTruthy()
    fireEvent.blur(screen.getByRole('textbox', { name: '회사·부서' }))
    expect(put).toHaveBeenCalledTimes(1)

    const file = new File([new Uint8Array([1])], 'logo.png', { type: 'image/png' })
    fireEvent.change(screen.getByLabelText('로고 파일'), { target: { files: [file] } })
    await waitFor(() => expect(upload).toHaveBeenCalledWith('/api/admin/projects/3/print-template/logo', file))
    expect((await screen.findByRole('img', { name: '로고 logo.png' })).getAttribute('src')).toBe('/api/attachments/9')
    fireEvent.click(screen.getByRole('button', { name: '로고 지우기' }))
    await waitFor(() => expect(put).toHaveBeenLastCalledWith('/api/admin/projects/3/print-template', expect.objectContaining({ logoId: null })))
  })

  it('says why the server refused a field', async () => {
    vi.spyOn(api, 'get').mockResolvedValue(SAVED)
    vi.spyOn(api, 'put').mockRejectedValue(new ApiError(400, 'BLANK_TITLE', '문서 제목 형식을 적으세요.'))
    render(<PrintTemplateForm projectId={3} projectName="신원장" />)
    const title = await screen.findByRole('textbox', { name: '문서 제목 형식' })
    fireEvent.change(title, { target: { value: ' ' } })
    fireEvent.blur(title)
    expect((await screen.findByRole('alert')).textContent).toBe('문서 제목 형식을 적으세요.')
  })
})
