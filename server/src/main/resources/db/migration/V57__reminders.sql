-- 다시 알림: a 확인요청 or an 영향확인 left waiting is told again in the bell (req.inbox.Reminders). The project sets after how many
-- days, and again every that many days while it waits; 0 turns it off.
alter table project add column remind_days int not null default 3 check (remind_days between 0 and 90);

-- The two reminder kinds. While unread one row per (user, item) stands, and a newer reminder replaces it. The expression
-- must read as req.inbox.InboxRepository writes it in its on conflict target (the kinds in NoteKind's order).
alter table notification drop constraint notification_kind_check;
alter table notification add constraint notification_kind_check
  check (kind in ('MENTION','REPLY','COMMENT','CONFIRM_REQUEST','CONFIRM_RESULT','TEXT_MENTION','ASSIGNED','STATUS','CHANGE','IMPACT','LINKED',
    'CONFIRM_REMINDER','IMPACT_REMINDER'));

drop index notification_coalesce;
create unique index notification_coalesce on notification
  (user_id, (case when kind = 'CHANGE' and detail->>'reset' is null then 'IMPACT' else kind end),
   (case when kind in ('ASSIGNED','LINKED') then actor_id else item_id end))
  where read_at is null and kind in ('ASSIGNED','STATUS','CHANGE','IMPACT','LINKED','CONFIRM_REMINDER','IMPACT_REMINDER');
