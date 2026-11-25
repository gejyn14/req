-- ASSIGNED: someone else made the user an item's owner.
alter table notification drop constraint notification_kind_check;
alter table notification add constraint notification_kind_check
  check (kind in ('MENTION','REPLY','CONFIRM_REQUEST','CONFIRM_RESULT','ASSIGNED','STATUS','CHANGE','IMPACT'));

-- 최근 본 항목 (RECENT: an item's detail opened, the newest 20 kept per user) and 고정 (PIN) of each user, for the 내 할 일
-- home and Mod+K. Written only by req.home.Marks. Items are only soft-deleted; the cascade is for tests that drop projects.
create table user_item_mark (
  user_id bigint not null references app_user on delete cascade,
  item_id bigint not null references item on delete cascade,
  kind text not null check (kind in ('RECENT','PIN')),
  at timestamptz not null,
  primary key (user_id, kind, item_id));
