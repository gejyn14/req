-- 영향확인 발생, for the 주간 보고: one row each time a flag opens on an (item, source) that had none open, at the
-- source's change. A repeat that refreshes an open flag writes none. Written only by req.impact, never updated or deleted.
-- Items and people are only soft-deleted; the cascades are for tests that drop projects and their seed users.
create table impact_raise (
  project_id bigint not null references project on delete cascade,
  item_id bigint not null references item on delete cascade,
  source_id bigint not null references item on delete cascade,
  actor_id bigint not null references app_user on delete cascade,
  at timestamptz not null);
create index impact_raise_week on impact_raise (project_id, at);
create index impact_raise_flag on impact_raise (item_id, source_id, at);

-- When a record began: a 주간 보고 of a week that starts earlier says the record cannot answer for it.
create table recorded_since (what text primary key, since timestamptz not null);
insert into recorded_since (what, since) values ('impact_raise', now());

-- The history rows the 현황 trend and the 주간 보고 read by time: creates, status changes, links, 영향확인 cleared.
-- req.status.HistoryReads repeats this predicate so the planner can use the index.
create index item_history_report on item_history (changed_at)
  where op = 'CREATE' or field = 'status' or field = 'impact' or field like 'link.%';
