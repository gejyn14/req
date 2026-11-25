-- The statuses of 현업 and BA 요구사항 are fixed by code (BizReqStatus, BaReqStatus); the admin can no longer edit them.
-- Items keep their labels: one from before Phase 2 acts as 작성중 until its first action.
update template set statuses = '["작성중","제출","분석중","반영완료","반려"]'::jsonb, version = version + 1
 where item_type = 'BIZ_REQ' and statuses <> '["작성중","제출","분석중","반영완료","반려"]'::jsonb;
update template set statuses = '["작성중","확인요청","확인완료","보완요청"]'::jsonb, version = version + 1
 where item_type = 'BA_REQ' and statuses <> '["작성중","확인요청","확인완료","보완요청"]'::jsonb;

-- Why a row happened: the action (SUBMIT, CONFIRM, ...) or AUTO:<rule>; null for a person's own edit.
alter table item_history add column cause text;
-- EVENT rows record what changes no item value: a round opened, an answer given or reset, 영향확인 cleared.
alter table item_history drop constraint item_history_op_check;
alter table item_history add constraint item_history_op_check
  check (op in ('CREATE','UPDATE','DELETE','RESTORE','MOVE','EVENT'));
alter table item_history add constraint item_history_event_field check (op <> 'EVENT' or field in ('round','answer','impact'));

-- One confirmation round of a BA 요구사항: who asked, the frozen recipients, how it ended. Written only by req.flow, under
-- the BA 요구사항's row lock.
create table confirm_round (
  id bigint generated always as identity primary key,
  project_id bigint not null references project,
  item_id bigint not null references item,
  seq int not null,
  requested_by bigint not null references app_user,
  requested_at timestamptz not null,
  reason text not null check (reason in ('REQUEST','CONTENT_CHANGED')),
  outcome text check (outcome in ('CONFIRMED','REVISION','CANCELLED')),
  closed_at timestamptz,
  unique (item_id, seq),
  check ((outcome is null) = (closed_at is null)));
-- At most one open round per item: the item is 확인요청 while its round is open.
create unique index confirm_round_open on confirm_round (item_id) where outcome is null;

create table confirm_recipient (
  round_id bigint not null references confirm_round,
  user_id bigint not null references app_user,
  answer text check (answer in ('CONFIRMED','REVISION')),
  answered_at timestamptz,
  comment_id bigint references comment,           -- the 보완요청 comment
  primary key (round_id, user_id),
  check ((answer is null) = (answered_at is null)),
  check (answer is distinct from 'REVISION' or comment_id is not null));
-- The rounds a user still has to answer (확인 대기; a recipient deactivated mid-round).
create index confirm_recipient_waiting on confirm_recipient (user_id, round_id) where answer is null;
