-- 의견 보내기: what a user wrote from inside the app, the page they were on and the build their browser ran.
create table feedback (
  id bigint generated always as identity primary key,
  project_id bigint references project,
  user_id bigint not null references app_user,
  at timestamptz not null,
  page text,
  build_id text,
  body text not null,
  status text not null default 'NEW' check (status in ('NEW','DONE')),
  done_by bigint references app_user,
  done_at timestamptz,
  check ((status = 'DONE') = (done_by is not null and done_at is not null)));

-- The Seoul days on which each user made a signed-in request (req.usage.ActiveDays).
create table user_day (
  user_id bigint not null references app_user,
  day date not null,
  primary key (user_id, day));

-- The batches an Excel import wrote. item_history keeps a batch's rows but not where the batch came from, so without
-- this an imported item and one written in req look the same.
create table import_batch (
  batch_id uuid primary key,
  project_id bigint not null references project,
  user_id bigint not null references app_user,
  at timestamptz not null);
