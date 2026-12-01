import { useEffect, useState, type FormEvent } from 'react'
import { ApiError, api } from '../api/http'
import { platform } from '../platform'
import { seoulText } from '../time'
import { ConfirmDialog } from '../ui/Dialog'
import { ErrorNote, Loading } from '../ui/State'

/** One of my tokens as the server lists it: never the token itself, which is shown once when made. */
export interface McpToken {
  id: number
  name: string
  prefix: string
  createdAt: string
  lastUsedAt: string | null
}

interface TokenList {
  enabled: boolean
  tokens: McpToken[]
}

/** The address an AI tool connects to: this server, as the browser reaches it. */
export const mcpUrl = () => `${window.location.origin}/mcp`

/** What connects Claude Code to req with the token. */
export const claudeCommand = (token: string) => `claude mcp add --transport http req ${mcpUrl()} --header "Authorization: Bearer ${token}"`

const message = (err: unknown, fallback: string) => (err instanceof ApiError ? err.message : fallback)

/**
 * 내 계정 → AI 연결 (MCP): a person makes and removes their own tokens. A new token, and the command that connects
 * Claude Code with it, show until the page is left; the list keeps only a token's first characters.
 */
export function McpTokens() {
  const [list, setList] = useState<TokenList | null>(null)
  const [error, setError] = useState('')
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [made, setMade] = useState<{ token: string; name: string } | null>(null)
  const [removing, setRemoving] = useState<McpToken | null>(null)

  const load = async () => {
    try {
      setList(await api.get<TokenList>('/api/mcp/tokens'))
    } catch (err) {
      setError(message(err, '토큰 목록을 불러오지 못했습니다. 새로 고쳐 보세요.'))
    }
  }

  useEffect(() => {
    void load()
  }, [])

  async function create(e: FormEvent) {
    e.preventDefault()
    setError('')
    setBusy(true)
    try {
      const r = await api.post<{ token: string; view: McpToken }>('/api/mcp/tokens', { name: name.trim() })
      setMade({ token: r.token, name: r.view.name })
      setName('')
      await load()
    } catch (err) {
      setError(message(err, '토큰을 만들지 못했습니다. 잠시 뒤 다시 해 보세요.'))
    } finally {
      setBusy(false)
    }
  }

  const revoke = async (t: McpToken) => {
    try {
      await api.del(`/api/mcp/tokens/${t.id}`)
      await load()
      return null
    } catch (err) {
      return message(err, '토큰을 폐기하지 못했습니다. 잠시 뒤 다시 해 보세요.')
    }
  }

  const off = list !== null && !list.enabled

  return (
    <section className="card mcp" aria-labelledby="mcp-title">
      <h3 id="mcp-title">AI 연결 (MCP)</h3>
      <p className="meta">
        Claude 데스크톱 앱이나 Claude Code 같은 AI 도구가 내 권한으로 이 시스템을 읽고 씁니다. AI가 바꾼 내용은 내 이름으로 이력에 남고 AI로 표시됩니다. 토큰은 비밀번호처럼 다루고 남에게 주지 마세요.
      </p>
      {off && <p className="meta mcp-off" role="status">관리자가 이 서버의 AI 연결을 껐습니다. 새 토큰을 만들 수 없고 있던 토큰도 다시 켤 때까지 쉽니다.</p>}
      <form className="inline-form" onSubmit={create}>
        <label className="field grow">
          <span>토큰 이름</span>
          <input className="inp" value={name} maxLength={40} placeholder="예: 내 노트북 Claude Code" onChange={(e) => setName(e.target.value)} disabled={off} />
        </label>
        <button className="btn primary" type="submit" disabled={busy || off || !name.trim()}>토큰 만들기</button>
      </form>
      {error && <ErrorNote>{error}</ErrorNote>}
      {made && <MadeToken token={made.token} name={made.name} />}
      {!list ? (!error && <Loading>토큰을 불러오는 중…</Loading>) : list.tokens.length === 0 ? (
        <p className="meta">아직 만든 토큰이 없습니다.</p>
      ) : (
        <table className="tbl mcp-tokens" aria-label="내 토큰">
          <thead>
            <tr><th>이름</th><th>앞자리</th><th>만든 때</th><th>마지막 사용</th><th><span className="sr">폐기</span></th></tr>
          </thead>
          <tbody>
            {list.tokens.map((t) => (
              <tr key={t.id}>
                <td>{t.name}</td>
                <td><code>{t.prefix}…</code></td>
                <td className="nowrap">{seoulText(t.createdAt)}</td>
                <td className="nowrap">{t.lastUsedAt ? seoulText(t.lastUsedAt) : '쓴 적 없음'}</td>
                <td><button type="button" className="btn ghost sm" aria-label={`${t.name} 토큰 폐기`} onClick={() => setRemoving(t)}>폐기</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {removing && (
        <ConfirmDialog title="토큰 폐기" submitLabel="폐기" onClose={() => setRemoving(null)} onConfirm={() => revoke(removing)}
          note={`${removing.name} 토큰으로 연결한 AI 도구는 바로 이 시스템을 쓰지 못합니다. 되돌릴 수 없습니다.`} />
      )}
    </section>
  )
}

/** A token just made: itself, the address and the Claude Code command, each to copy. Gone once the page is left. */
function MadeToken({ token, name }: { token: string; name: string }) {
  const command = claudeCommand(token)
  return (
    <div className="mcp-made">
      <p><strong>{name}</strong> 토큰을 만들었습니다. 이 화면을 떠나면 다시 볼 수 없습니다. 지금 복사해 두세요.</p>
      <CopyRow label="Claude Code 연결 명령" value={command} />
      <CopyRow label="주소" value={mcpUrl()} />
      <CopyRow label="토큰" value={token} />
      <p className="meta">Claude 데스크톱 앱은 관리자가 나눠 준 확장 파일(req.mcpb)을 두 번 눌러 설치하고 서버 주소와 토큰을 넣습니다.</p>
      <p className="meta">다른 AI 도구는 주소와 함께 Authorization 머리글에 Bearer와 토큰을 넣습니다.</p>
    </div>
  )
}

function CopyRow({ label, value }: { label: string; value: string }) {
  const [said, setSaid] = useState('')
  const copy = () => {
    platform.writeClipboardText(value).then(() => setSaid('복사했습니다.'), () => setSaid('복사하지 못했습니다. 글을 골라 직접 복사하세요.'))
  }
  return (
    <div className="mcp-copy">
      <span className="mcp-copy-label">{label}</span>
      <code className="mcp-value">{value}</code>
      <button type="button" className="btn sm" onClick={copy}>{label} 복사</button>
      <span className="copytip" role="status" data-shown={said ? '' : undefined}>{said}</span>
    </div>
  )
}
