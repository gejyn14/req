-- Open 영향확인 flags: one per (flagged item, source item), the newest change of the source that reached it. 확인 deletes
-- the item's rows. Written only by req.impact.
create table impact_flag (
  item_id bigint not null references item,
  source_id bigint not null references item,
  project_id bigint not null references project,
  item_type text not null,                      -- copied like comment_thread.item_type (V13): list-scoped counts
  actor_id bigint not null references app_user,
  at timestamptz not null,
  primary key (item_id, source_id));
create index impact_flag_list on impact_flag (project_id, item_type, item_id);
-- The bell's 영향확인 대기 list: live items I own.
create index item_owner on item (owner_id) where owner_id is not null and deleted_at is null;
