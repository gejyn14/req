-- What the rich text bodies mention with # (§6.8), by source item and field. The bodies are the truth: each write of
-- a field replaces that field's rows (req.mention.MentionIndex). A mention is not a typed link: it raises no 영향확인
-- flag, and the 추적표 and 누락 점검 never read it. Trashed items keep their rows; readers leave them out.
-- target_id has no foreign key: its check would lock the target's row (key share) while a batch writing the target
-- holds it for update, so two people writing two items that mention each other would wait on each other. The writer
-- keeps only targets of the source's project, items are only soft-deleted, and readers join item.
create table item_mention (
  source_id bigint not null references item on delete cascade,
  field_key text not null,
  target_id bigint not null,
  primary key (source_id, field_key, target_id));
-- 언급된 곳: the bodies that mention an item.
create index item_mention_target on item_mention (target_id);

-- TEXT_MENTION: someone named the user with @ in an item's text.
alter table notification drop constraint notification_kind_check;
alter table notification add constraint notification_kind_check
  check (kind in ('MENTION','REPLY','CONFIRM_REQUEST','CONFIRM_RESULT','TEXT_MENTION','ASSIGNED','STATUS','CHANGE','IMPACT'));

-- A comment's #[name](item:id) tokens leave its search text too, like its @ tokens (V11).
alter table comment drop column search_body;
alter table comment add column search_body text
  generated always as (lower(regexp_replace(body, '(@\[[^\[\]]*\]\(user:\d+\)|#\[[^\[\]]*\]\(item:\d+\))', '', 'g'))) stored;
create index comment_search on comment using gin (search_body gin_trgm_ops);
