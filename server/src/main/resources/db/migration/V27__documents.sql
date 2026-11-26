-- Co-edited documents (Y1). Yjs runs in the browser; the server stores its bytes and never merges them.
-- An item type has a document when its template says so; one document per item, made when it is first opened.
alter table template add column document boolean not null default false;
-- 화면 first: the 화면설계서 is a document about one screen, and pasted screen captures are most of it.
update template set document = true, version = version + 1 where item_type = 'SCREEN';

-- The readable copy is the latest ProseMirror JSON a client sent and its text, holding every update up to
-- readable_seq. Search, history and the 개발 명세 read it; the Yjs state stays the source.
create table doc (
  item_id bigint primary key references item,
  created_at timestamptz not null default now(),
  readable jsonb,
  text text not null default '',
  search_text text not null default '',
  readable_seq bigint not null default 0,
  readable_by bigint references app_user,
  readable_at timestamptz);
create index doc_search on doc using gin (search_text gin_trgm_ops);

-- Every change in the order it was stored (seq from 1 per document), written before anyone else is sent it. Rows the
-- latest snapshot covers stay until the next one is kept, so the snapshot before it plus these rows rebuild it.
create table doc_update (
  item_id bigint not null references doc,
  seq bigint not null,
  data bytea not null,
  user_id bigint not null references app_user,
  at timestamptz not null,
  primary key (item_id, seq));

-- A whole state a client uploaded (Y.encodeStateAsUpdate), checked to hold every update up to seq. Every one is kept:
-- they are the 버전 기록. people, first_at and last_at: who wrote the updates it replaced, and when.
create table doc_snapshot (
  id bigint generated always as identity primary key,
  item_id bigint not null references doc,
  seq bigint not null,
  data bytea not null,
  state_vector bytea not null,
  made_by bigint not null references app_user,
  made_at timestamptz not null,
  people bigint[] not null,
  first_at timestamptz,
  last_at timestamptz,
  unique (item_id, seq));
