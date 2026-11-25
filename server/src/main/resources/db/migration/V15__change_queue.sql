-- What each committed change asks the reactors to do. A row is written in the change's own transaction (a rolled-back
-- try leaves none) and deleted in the transaction that reacts to it (a crashed reaction leaves it for the next pass).
create table change_queue (
  id bigint generated always as identity primary key,
  lane text not null check (lane in ('FLOW','IMPACT','NOTIFY')),
  project_id bigint not null references project,
  actor_id bigint not null references app_user,
  origin text not null check (origin in ('USER','IMPORT')),
  at timestamptz not null,
  changes jsonb not null,                        -- a JSON array of Change, at most ChangeLog.ROW_CHANGES entries
  attempts int not null default 0,
  not_before timestamptz not null default now(), -- 'infinity' parks a row that failed ChangeReactor.MAX_ATTEMPTS times
  last_error text);
create index change_queue_due on change_queue (lane, not_before, id);
