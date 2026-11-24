-- V8__comments.sql
create table comment_thread (id bigint generated always as identity primary key, project_id bigint not null references project,
  item_id bigint not null references item, field text, anchor jsonb, resolved_at timestamptz, resolved_by bigint references app_user,
  created_by bigint not null references app_user, created_at timestamptz not null default now());
create index comment_thread_open on comment_thread (item_id) where resolved_at is null;
create table comment (id bigint generated always as identity primary key, thread_id bigint not null references comment_thread,
  author_id bigint not null references app_user, body text not null, mentions bigint[] not null default '{}',
  created_at timestamptz not null default now(), edited_at timestamptz, deleted_at timestamptz);
create index comment_search on comment using gin (body gin_trgm_ops);
-- Every thread of an item (the 댓글 tab shows resolved ones too), and the comments of a thread in order: without them
-- each thread read would scan comment_thread or comment in full.
create index comment_thread_item on comment_thread (item_id);
create index comment_by_thread on comment (thread_id, id);
