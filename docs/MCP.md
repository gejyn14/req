# AI 연결 (MCP)

req speaks the Model Context Protocol at `/mcp`, so an AI assistant (Claude Code, Claude Desktop, or the company's in-network Claude) reads and writes req as the person who connected it. It runs inside the req server: there is no other process to install.

## How a person connects

1. In req, open **내 계정** (top bar) → **AI 연결 (MCP)**.
2. Type a name for the token (for example `내 노트북 Claude Code`) and press **토큰 만들기**.
3. The token and the command below are shown once. Copy the command and run it in a terminal:

   ```bash
   claude mcp add --transport http req <req 서버 주소>/mcp --header "Authorization: Bearer req_…"
   ```

   Other clients take the address `https://<req server>/mcp` and the header `Authorization: Bearer <token>`.
4. **폐기** stops a token at once. The list shows when each token was last used, at most five minutes stale.

### Claude Desktop

A custom connector in Claude Desktop does not work for req: Anthropic's cloud makes that connection, so it cannot reach a
server inside the company network or an address with its own port such as `:8080`. Claude Desktop reaches req through a desktop extension
instead, which runs on the person's PC with the Node that Claude Desktop ships, so nothing else is installed.

- `mcpb/` holds it: `manifest.json` and `server/bridge.js`, which passes each message from Claude Desktop to `/mcp` with
  the token. It has no dependencies.
- `mcpb/build.sh <out.mcpb> [server address] [ca.crt]` packs it. The address fills in 서버 주소 at install. A CA shipped
  in the file is trusted along with the PC's own store, for a server whose certificate an in-house CA signed.
- A person double-clicks the `.mcpb` (or Settings → Extensions → Install Extension), enters 서버 주소 and the token, and
  turns it on. The tools then show under the extension in a new chat.

A token acts as its person, with exactly their role and 업무. A token also stops when its person is deactivated, and it is refused while that person must change their password.

## What the AI can do

Every tool goes through the services the screens call. Permissions, value checks, 필수 칸, the status rules, history, notifications and the live lists all apply unchanged. A refused write comes back as a tool error that carries the Korean message the screen would show.

| Tool | What it does |
| --- | --- |
| `get_context` | The person, their role and 업무; the projects; one project's 업무, 현행 시스템 and item types with their statuses |
| `describe_type` | One type's fields (key, label, type, 필수, choices), statuses, link types and 진행 actions |
| `search` | Full-text search over items, comments and documents, like the search box |
| `list_items` | One page of a list, with the list's filters: 업무, 상태, 담당자, 내 것만, 구분, 현행 시스템, parent, text |
| `get_item` | One item with its fields, child rows, document (as markdown), open comments, 영향확인, 진행 actions and `version`; optionally its history |
| `get_links` | The item's links, and optionally the 연결 보기 trace upstream and downstream |
| `get_spec` | 개발 명세 of an item |
| `get_comments` | The item's comment threads |
| `create_item` | Creates an item, as 행 추가 does |
| `update_item` | Changes fields of an item; needs the `version` from `get_item` |
| `change_status` | Moves the status: 진행 actions for 현업/BA 요구사항, otherwise the status, with a reason where one is needed |
| `delete_item` | Moves an item to the 휴지통 |
| `link_items` / `unlink_items` | 연결 추가 and 연결 삭제 |
| `add_comment` | A new thread on the row or a field, or a reply; can mark the thread 해결 |
| `get_screen` | A 화면's HTML versions, its pins with their CSS selectors, its 명세, 요청, 화면 요소, the 프로세스 and 프로그램 it uses, and open comments, and one file's source (long files in parts) |
| `upload_screen_html` | A new version of a 화면's HTML from text files written whole (`html` for one page, or `files`) |
| `pin_on_screen` / `unpin_screen` | Pins a 요청, 명세 or new comment on an element found by a CSS selector; takes a pin off |
| `diff_screen_html` | One file's changes between two versions, as `diff -u` writes them |
| `list_decks` | The 기획서 (PPT and 엑셀 files) of a project, one 업무 or one RFP 요구사항, newest upload first |
| `read_deck` | One version of a 기획서: each slide's title, text, speaker notes and text boxes with where they stand (20 slides a read), or an 엑셀 file's sheets |
| `read_sheet` | One sheet of an 엑셀 기획서 as tab-separated rows, with its formulas, notes, merged cells and hidden rows and columns (200 rows a read) |
| `get_slide_image` | One slide drawn as a PNG, 1920 pixels wide |

`create_item` and `update_item` take 소속 (the code of the 화면 or 업무 규칙 a 요청 or 명세 belongs to) and 화면 요소 (a 화면 IO 항목's code). `get_item` shows them as `belongsTo`. The screens call 현업 요구사항 요청 and BA 요구사항 명세, and `get_context` says so (`shownAs`).

A write that changes an item's cells checks, under the item's row lock, that the item is still at the `version` the AI read. If someone changed it meanwhile, nothing is written, and the AI is told to read the item again.

Changes appear in 이력 under the person's name, with **AI** beside the 작업 (history cause `MCP`). Links and comments do not carry the mark, because their history has no cause column: they read as the person's own.

Not offered through MCP: writing a co-edited document (the 문서 tab), attached files, 기준선, 영향확인 확인, restoring from the 휴지통, and anything under 관리.

## Turning it off

In `config/application.yml`:

```yaml
req:
  mcp:
    enabled: false
```

Then restart the server. With MCP off, `/mcp` answers 403 to every token, and nobody can make a new token. Tokens already made are kept, so they work again once it is back on, and their owners can still remove them. The default is on.

## Protocol notes

- Transport: Streamable HTTP in its stateless form. `POST /mcp` takes one JSON-RPC 2.0 message, or a batch of up to 20, and answers with `application/json`. A notification gets 202 with no body. No `Mcp-Session-Id` is issued, and `GET` and `DELETE` answer 405.
- Versions: `2025-11-25`, `2025-06-18` and `2025-03-26`. `initialize` answers with the client's version when it is one of these, otherwise with the newest.
- Methods: `initialize`, `ping`, `tools/list` and `tools/call`. Any other method gets -32601.
- Auth: only `Authorization: Bearer <token>`. The session cookie is never read, and no CSRF token is asked. Only the token's SHA-256 is stored, and tokens start with `req_`.
- `Origin`: a request that carries one must come from req's own address, or from one listed in `req.mcp.allowed-origins` (comma-separated). Otherwise it gets 403. This guards against DNS rebinding.
- Results are compact JSON text. Lists are paged, and long text is cut with a note saying so. Times are Seoul time.
- Token creation and removal are written to the audit log (`MCP_TOKEN_CREATED`, `MCP_TOKEN_REVOKED`).
