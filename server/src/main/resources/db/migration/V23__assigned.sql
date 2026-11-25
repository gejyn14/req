-- ASSIGNED coalesces per (user, actor) while unread: one note counts the items one person made the user owner of, and
-- names the newest. STATUS, CHANGE and IMPACT stay one unread row per (user, item, kind). The expression must read as
-- req.inbox.InboxRepository writes it in its on conflict target.
with folded as (
  select id, count(*) over w as n, row_number() over (w order by updated_at desc, id desc) as newest
  from notification where kind = 'ASSIGNED' and read_at is null
  window w as (partition by user_id, actor_id))
update notification n set count = f.n from folded f where n.id = f.id and f.newest = 1;
delete from notification n where n.kind = 'ASSIGNED' and n.read_at is null and exists (
  select 1 from notification m where m.kind = 'ASSIGNED' and m.read_at is null and m.user_id = n.user_id and m.actor_id = n.actor_id
    and (m.updated_at, m.id) > (n.updated_at, n.id));

drop index notification_coalesce;
create unique index notification_coalesce on notification (user_id, kind, (case when kind in ('ASSIGNED') then actor_id else item_id end))
  where read_at is null and kind in ('ASSIGNED','STATUS','CHANGE','IMPACT');
