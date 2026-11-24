-- V9__attachments.sql
create table blob_file (sha256 text primary key, size bigint not null, created_at timestamptz not null default now());
create table attachment (id bigint generated always as identity primary key, project_id bigint not null references project,
  item_id bigint references item, comment_id bigint references comment, sha256 text not null references blob_file,
  file_name text not null, content_type text not null, size bigint not null,
  uploaded_by bigint not null references app_user, uploaded_at timestamptz not null default now(),
  removed_at timestamptz, removed_by bigint references app_user, check ((item_id is null) <> (comment_id is null)));
create index attachment_item on attachment (item_id) where removed_at is null;
-- 삭제된 파일 of an item, the attachments of the comments a thread view shows, and the GC's "still referenced" probe:
-- without them each would scan attachment in full.
create index attachment_item_removed on attachment (item_id) where removed_at is not null;
create index attachment_comment on attachment (comment_id) where comment_id is not null;
create index attachment_sha on attachment (sha256);
