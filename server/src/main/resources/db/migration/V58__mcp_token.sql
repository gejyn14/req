-- AI 연결 (MCP): a person's own access tokens for /mcp (req.mcp). Only the token's SHA-256 is kept, as hex; the token itself
-- is shown once when it is made. A token stops working when it is revoked or its user is deactivated.
create table mcp_token (
  id bigint generated always as identity primary key,
  user_id bigint not null references app_user,
  name text not null check (length(name) between 1 and 40),
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  -- the token's first characters, shown in the list so a person tells their tokens apart
  prefix text not null,
  created_at timestamptz not null,
  -- written at most every few minutes (req.mcp.McpTokenService)
  last_used_at timestamptz,
  revoked_at timestamptz);

create index mcp_token_live on mcp_token (user_id) where revoked_at is null;
