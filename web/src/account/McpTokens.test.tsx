import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError, api } from '../api/http'
import { platform } from '../platform'
import { claudeCommand, McpTokens, mcpUrl, type McpToken } from './McpTokens'

const token = (id: number, over: Partial<McpToken> = {}): McpToken => ({
  id, name: `토큰 ${id}`, prefix: 'req_AbCdEfGh', createdAt: '2026-11-29T01:00:00Z', lastUsedAt: null, ...over,
})

describe('McpTokens', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('lists my tokens by their first characters, with when each was made and last used', async () => {
    vi.spyOn(api, 'get').mockResolvedValue({ enabled: true, tokens: [token(2, { lastUsedAt: '2026-11-29T03:30:00Z' }), token(1)] })
    render(<McpTokens />)
    const table = await screen.findByRole('table', { name: '내 토큰' })
    const rows = within(table).getAllByRole('row').slice(1).map((r) => within(r).getAllByRole('cell').slice(0, 4).map((c) => c.textContent))
    expect(rows).toEqual([
      ['토큰 2', 'req_AbCdEfGh…', '2026-11-29 10:00', '2026-11-29 12:30'],
      ['토큰 1', 'req_AbCdEfGh…', '2026-11-29 10:00', '쓴 적 없음'],
    ])
  })

  it('makes a token, then shows it once with the Claude Code command to copy', async () => {
    const get = vi.spyOn(api, 'get').mockResolvedValueOnce({ enabled: true, tokens: [] })
      .mockResolvedValue({ enabled: true, tokens: [token(5, { name: '내 노트북' })] })
    const post = vi.spyOn(api, 'post').mockResolvedValue({ token: 'req_secret123', view: token(5, { name: '내 노트북' }) })
    const copy = vi.spyOn(platform, 'writeClipboardText').mockResolvedValue()
    render(<McpTokens />)
    expect(await screen.findByText('아직 만든 토큰이 없습니다.')).toBeTruthy()
    const make = screen.getByRole('button', { name: '토큰 만들기' })
    expect(make).toHaveProperty('disabled', true)
    fireEvent.change(screen.getByRole('textbox', { name: '토큰 이름' }), { target: { value: ' 내 노트북 ' } })
    fireEvent.click(make)
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/mcp/tokens', { name: '내 노트북' }))
    const command = `claude mcp add --transport http req ${window.location.origin}/mcp --header "Authorization: Bearer req_secret123"`
    expect(claudeCommand('req_secret123')).toBe(command)
    expect(await screen.findByText(command)).toBeTruthy()
    expect(screen.getByText(mcpUrl())).toBeTruthy()
    expect(screen.getByText('req_secret123')).toBeTruthy()
    expect(screen.getByText(/이 화면을 떠나면 다시 볼 수 없습니다/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Claude Code 연결 명령 복사' }))
    await waitFor(() => expect(copy).toHaveBeenCalledWith(command))
    expect(await screen.findByText('복사했습니다.')).toBeTruthy()
    expect(get).toHaveBeenCalledTimes(2)
    expect(await screen.findByRole('table', { name: '내 토큰' })).toBeTruthy()
  })

  it('asks before 폐기, then removes the token', async () => {
    vi.spyOn(api, 'get').mockResolvedValueOnce({ enabled: true, tokens: [token(3)] }).mockResolvedValue({ enabled: true, tokens: [] })
    const del = vi.spyOn(api, 'del').mockResolvedValue({ ok: true })
    render(<McpTokens />)
    fireEvent.click(await screen.findByRole('button', { name: '토큰 3 토큰 폐기' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog.textContent).toContain('바로 이 시스템을 쓰지 못합니다')
    fireEvent.click(within(dialog).getByRole('button', { name: '폐기' }))
    await waitFor(() => expect(del).toHaveBeenCalledWith('/api/mcp/tokens/3'))
    expect(await screen.findByText('아직 만든 토큰이 없습니다.')).toBeTruthy()
  })

  it('says when the admin turned AI 연결 off, and makes no token then', async () => {
    vi.spyOn(api, 'get').mockResolvedValue({ enabled: false, tokens: [token(4)] })
    render(<McpTokens />)
    expect((await screen.findByRole('status')).textContent).toContain('관리자가 이 서버의 AI 연결을 껐습니다')
    expect(screen.getByRole('textbox', { name: '토큰 이름' })).toHaveProperty('disabled', true)
    expect(screen.getByRole('button', { name: '토큰 만들기' })).toHaveProperty('disabled', true)
    expect(screen.getByRole('button', { name: '토큰 4 토큰 폐기' })).toHaveProperty('disabled', false)
  })

  it('shows the server\'s reason when a token cannot be made', async () => {
    vi.spyOn(api, 'get').mockResolvedValue({ enabled: true, tokens: [] })
    vi.spyOn(api, 'post').mockRejectedValue(new ApiError(409, 'TOO_MANY_TOKENS', '토큰은 10개까지 둘 수 있습니다. 쓰지 않는 토큰을 먼저 폐기하세요.'))
    render(<McpTokens />)
    fireEvent.change(await screen.findByRole('textbox', { name: '토큰 이름' }), { target: { value: '열한 번째' } })
    fireEvent.click(screen.getByRole('button', { name: '토큰 만들기' }))
    expect((await screen.findByRole('alert')).textContent).toContain('10개까지')
  })
})
