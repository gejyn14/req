-- One change, one note: the 담당 of a changed item who also owns items it flags was told twice, a 내용 변경 note and an
-- 영향확인 note saying the same lines (a hub 테이블's 담당 whose 프로그램 use it, F2). A CHANGE about an item, other than a
-- 다시 확인, now shares the unread IMPACT row about it (req.inbox.Note#row): its count is the open flags, its lines say
-- what changed. The second column must read as req.inbox.InboxRepository writes it in its on conflict target; the third
-- is V45's.
update notification c set read_at = now()
where c.kind = 'CHANGE' and c.read_at is null and c.detail->>'reset' is null
  and exists (select 1 from notification i where i.user_id = c.user_id and i.kind = 'IMPACT' and i.item_id = c.item_id and i.read_at is null);

drop index notification_coalesce;
create unique index notification_coalesce on notification
  (user_id, (case when kind = 'CHANGE' and detail->>'reset' is null then 'IMPACT' else kind end),
   (case when kind in ('ASSIGNED','LINKED') then actor_id else item_id end))
  where read_at is null and kind in ('ASSIGNED','STATUS','CHANGE','IMPACT','LINKED');
