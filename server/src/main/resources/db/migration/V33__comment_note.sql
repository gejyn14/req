-- COMMENT: a new thread on an item the user wrote or owns, so a question asked without @ reaches its writer.
alter table notification drop constraint notification_kind_check;
alter table notification add constraint notification_kind_check
  check (kind in ('MENTION','REPLY','COMMENT','CONFIRM_REQUEST','CONFIRM_RESULT','TEXT_MENTION','ASSIGNED','STATUS','CHANGE','IMPACT'));
