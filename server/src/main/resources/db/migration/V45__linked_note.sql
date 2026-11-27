-- LINKED: a link added, removed or changed on an item the user is told of. One unread row per (user, actor), like
-- ASSIGNED: a link setup made one link at a time left a 개발자 93 unread 내용 변경 notes, one per own item (D1 concern 1).
-- Link notes written before stay CHANGE rows. The expression must read as req.inbox.InboxRepository writes it in its on
-- conflict target (the kinds in NoteKind's order).
alter table notification drop constraint notification_kind_check;
alter table notification add constraint notification_kind_check
  check (kind in ('MENTION','REPLY','COMMENT','CONFIRM_REQUEST','CONFIRM_RESULT','TEXT_MENTION','ASSIGNED','STATUS','CHANGE','IMPACT','LINKED'));

drop index notification_coalesce;
create unique index notification_coalesce on notification (user_id, kind, (case when kind in ('ASSIGNED','LINKED') then actor_id else item_id end))
  where read_at is null and kind in ('ASSIGNED','STATUS','CHANGE','IMPACT','LINKED');
