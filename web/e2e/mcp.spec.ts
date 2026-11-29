import { expect, request, test } from '@playwright/test'
import { BASE_URL, loginAs } from './support'

test('ba1 makes an AI 연결 token on 내 계정, an AI tool reads req with it, and 폐기 stops it', async ({ page }) => {
  await loginAs(page, 'ba1')
  await page.getByRole('link', { name: '내 계정' }).click()
  await expect(page).toHaveURL(/\/account$/)
  const mcp = page.getByRole('region', { name: 'AI 연결 (MCP)' })
  await expect(mcp).toBeVisible()

  const name = `e2e 노트북 ${Date.now()}`
  await mcp.getByRole('textbox', { name: '토큰 이름' }).fill(name)
  await mcp.getByRole('button', { name: '토큰 만들기' }).click()
  const token = (await mcp.locator('.mcp-value').filter({ hasText: /^req_/ }).textContent()) ?? ''
  expect(token).toMatch(/^req_[A-Za-z0-9_-]{40}$/)
  await expect(mcp.getByText(`claude mcp add --transport http req ${BASE_URL}/mcp --header "Authorization: Bearer ${token}"`)).toBeVisible()
  const row = mcp.getByRole('table', { name: '내 토큰' }).getByRole('row').filter({ hasText: name })
  await expect(row).toContainText('쓴 적 없음')

  // an AI tool: no cookie, only the token
  const ai = await request.newContext({ baseURL: BASE_URL })
  const rpc = async (id: number, method: string, params: unknown) => {
    const res = await ai.post('/mcp', {
      data: { jsonrpc: '2.0', id, method, params },
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json, text/event-stream' },
    })
    expect(res.status()).toBe(200)
    return res.json()
  }
  const init = await rpc(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'e2e', version: '1' } })
  expect(init.result.protocolVersion).toBe('2025-06-18')
  expect(init.result.serverInfo.name).toBe('req')
  expect((await ai.post('/mcp', { data: { jsonrpc: '2.0', method: 'notifications/initialized' }, headers: { Authorization: `Bearer ${token}` } })).status()).toBe(202)

  const list = await rpc(2, 'tools/list', {})
  expect(list.result.tools.map((t: { name: string }) => t.name)).toEqual(expect.arrayContaining(['get_context', 'list_items', 'get_item', 'update_item']))

  const read = await rpc(3, 'tools/call', { name: 'get_context', arguments: {} })
  expect(read.result.isError).toBe(false)
  const context = JSON.parse(read.result.content[0].text)
  expect(context.me.login).toBe('ba1')
  expect(context.project.types.map((t: { label: string }) => t.label)).toContain('화면')

  await page.reload()
  await expect(row).not.toContainText('쓴 적 없음')
  await row.getByRole('button', { name: `${name} 토큰 폐기` }).click()
  await page.getByRole('alertdialog', { name: '토큰 폐기' }).getByRole('button', { name: '폐기' }).click()
  await expect(row).toHaveCount(0)
  const after = await ai.post('/mcp', { data: { jsonrpc: '2.0', id: 4, method: 'ping' }, headers: { Authorization: `Bearer ${token}` } })
  expect(after.status()).toBe(401)
  await ai.dispose()
})
