-- ASSIGNED: someone else made the user an item's owner.
alter table notification drop constraint notification_kind_check;
alter table notification add constraint notification_kind_check
  check (kind in ('MENTION','REPLY','CONFIRM_REQUEST','CONFIRM_RESULT','ASSIGNED','STATUS','CHANGE','IMPACT'));
