-- The bell's notifications (P5, P5a, P5b). Written only by req.inbox.Inbox. item_id is what the note is about: the
-- changed item, a comment's item, the BA 요구사항 of a round, or for IMPACT the source whose change flagged the user's
-- items (P5a). count: repeats of a coalesced STATUS or CHANGE; for IMPACT the user's open flags from the source.
create table notification (
  id bigint generated always as identity primary key,
  user_id bigint not null references app_user,
  project_id bigint not null references project,
  kind text not null check (kind in ('MENTION','REPLY','CONFIRM_REQUEST','CONFIRM_RESULT','STATUS','CHANGE','IMPACT')),
  item_id bigint not null references item,
  actor_id bigint not null references app_user,
  count int not null default 1,
  detail jsonb not null default '{}',
  created_at timestamptz not null,
  updated_at timestamptz not null,
  read_at timestamptz);
-- While unread, one STATUS, CHANGE or IMPACT row per (user, item, kind): a repeat updates it; after it is read a new
-- row starts.
create unique index notification_coalesce on notification (user_id, item_id, kind)
  where read_at is null and kind in ('STATUS','CHANGE','IMPACT');
create index notification_inbox on notification (user_id, project_id, updated_at desc, id desc);
create index notification_unread on notification (user_id, project_id) where read_at is null;
-- The 90-day purge of read rows.
create index notification_read on notification (read_at) where read_at is not null;

-- An IMPACT note's count and the bell's 확인 of one source read a source's flags; the primary key leads with item_id.
create index impact_flag_source on impact_flag (source_id);
